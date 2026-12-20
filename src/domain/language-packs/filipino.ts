import { normalizeSpreadsheetCellQuotes } from '../../shared/clipboard-parser.js';
import type { PronunciationEntry } from '../../shared/types.js';
import { applyPronunciationDict } from './myanmar.js';
import type { CleanScriptOptions, LanguagePack, ScriptCleanResult } from './types.js';

/**
 * Filipino (Tagalog / Taglish) language pack.
 *
 * Filipino is written in the Latin alphabet and is whitespace-delimited like
 * English/Spanish, but a plain generic word pack breaks it in three places:
 *  1. Enclitic particles (na, pa, ba, po, naman, lang, nga, daw/raw, din/rin…)
 *     belong to the preceding phrase and must never start a segment/line.
 *  2. Function words (ang, ng, sa, mga, at, kung, dahil…) must never end one.
 *  3. Digits are spoken as Tagalog words (and scripture refs as
 *     "kabanata … talata …"), so the alignment track has to expand them or
 *     MMS-FA aligns against tokens nobody said. Standalone "ng" is pronounced
 *     "nang" and "mga" is pronounced "manga" on the romanized track.
 *
 * Units are words. Default rate 2.5 words/sec (~150 wpm conversational
 * Filipino) with a 20-word segment cap ≈ an 8s clip, matching the 15 chars/sec
 * budgeting used by the Filipino script-breaker tool.
 */

const SRT_ARROW_TIMESTAMP_LINE_RE =
  /^\d{1,3}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,3}:\d{2}:\d{2}[,.]\d{1,3}(?:\s+.*)?$/;
const SRT_SINGLE_TIMESTAMP_LINE_RE = /^\d{1,3}:\d{2}:\d{2}[,.]\d{1,3}$/;
const SENTENCE_END_RE = /[.!?…]+["'”’)\]]*$/;
const CLAUSE_END_RE = /[,;:—–]+["'”’)\]]*$/;

/** Enclitics attach to the previous phrase; a break before one is invalid. */
export const FILIPINO_ENCLITICS = new Set([
  'na', 'pa', 'ba', 'nga', 'raw', 'daw', 'po', 'ho', 'naman', 'din', 'rin',
  'lang', 'lamang', 'pala', 'yata', 'muna', 'ulit', 'talaga', 'sana', 'kasi',
]);

/** Function words that must not be stranded at the end of a segment/line. */
export const FILIPINO_BAD_END = new Set([
  'ang', 'ng', 'sa', 'mga', 'ni', 'si', 'kina', 'kay', 'at', 'o', 'ngunit',
  'subalit', 'dahil', 'sapagkat', 'upang', 'para', 'kung', 'kapag', 'nang',
  'habang', 'ay', 'mula', 'hanggang', 'tungkol', 'ayon', 'bilang', 'laban',
  'tungo', 'patungo', 'kaya', 'bagaman', 'kahit', 'bago', 'pagkatapos',
  'noong', 'tuwing', 'saka', 'tsaka', 'pati', 'maging', 'man',
  // Taglish code-switching: English function words get the same protection.
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'or', 'but', 'for',
  'with', 'that', 'this', 'is', 'are', 'was', 'were', 'will', 'would',
  'can', 'could', 'should', 'my', 'your', 'his', 'her', 'their', 'our',
]);

/** Fixed phrases that must not be split across segments/lines. */
export const FILIPINO_PROTECTED_PHRASES = [
  'Espiritu Santo', 'Banal na Espiritu', 'Panginoong Jesus', 'Panginoong Hesus',
  'Salita ng Diyos', 'Mahal na Ina', 'Inang Maria', 'Birheng Maria',
  'Amang Diyos', 'Anak ng Diyos', 'Kaharian ng Diyos', 'Kaharian ng Langit',
  'Buhay na Walang Hanggan', 'Mabuting Balita', 'Panginoon naming Diyos',
  'Holy Spirit', 'Word of God', 'Kingdom of God',
];

const ONES = ['sero', 'isa', 'dalawa', 'tatlo', 'apat', 'lima', 'anim', 'pito', 'walo', 'siyam'];
const TEENS = [
  'sampu', 'labing-isa', 'labindalawa', 'labintatlo', 'labing-apat',
  'labinlima', 'labing-anim', 'labimpito', 'labingwalo', 'labinsiyam',
];
const TENS = [
  '', 'sampu', 'dalawampu', 'tatlumpu', 'apatnapu', 'limampu',
  'animnapu', 'pitumpu', 'walumpu', 'siyamnapu',
];

/** Convert an integer in 0..999,999 to spoken Tagalog words. */
export function filipinoNumberWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999_999) return String(n);
  if (n < 10) return ONES[n]!;
  if (n < 20) return TEENS[n - 10]!;
  if (n < 100) {
    const t = Math.floor(n / 10);
    const r = n % 10;
    return TENS[t]! + (r ? `'t ${ONES[r]}` : '');
  }
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    const head = h === 1 ? 'isang daan' : `${ONES[h]}ng daan`;
    return head + (r ? ` at ${filipinoNumberWords(r)}` : '');
  }
  const th = Math.floor(n / 1000);
  const r = n % 1000;
  const head = th === 1 ? 'isang libo' : `${filipinoNumberWords(th)}ng libo`;
  return head + (r ? ` at ${filipinoNumberWords(r)}` : '');
}

function decimalWords(v: string): string {
  if (!v.includes('.')) return filipinoNumberWords(parseInt(v, 10));
  const [a, b] = v.split('.');
  const frac = (b ?? '').split('').map((d) => ONES[Number(d)] ?? d).join(' ');
  return `${filipinoNumberWords(parseInt(a ?? '0', 10))} punto ${frac}`.trim();
}

/**
 * Expand digits into spoken Tagalog for the alignment track: scripture refs
 * (3:16 → "kabanata tatlo, talata labing-anim"), percentages and plain numbers.
 * Display text is never rewritten — this only feeds acoustic alignment.
 */
export function expandFilipinoNumbers(text: string): string {
  let out = String(text ?? '');
  out = out.replace(
    /\b(\d{1,3}):(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\b/g,
    (_m, a: string, b: string, c?: string) =>
      `kabanata ${filipinoNumberWords(Number(a))}, talata ${filipinoNumberWords(Number(b))}` +
      (c ? ` hanggang ${filipinoNumberWords(Number(c))}` : ''),
  );
  out = out.replace(/(\d+(?:\.\d+)?)\s*%/g, (_m, v: string) => `${decimalWords(v)} porsiyento`);
  out = out.replace(/\b\d+(?:\.\d+)?\b/g, (v) => decimalWords(v));
  return out;
}

export function normalizeFilipinoText(raw: string): string {
  return String(raw ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u3000/g, ' ')
    .replace(/[，。？！；：、]/g, (m) =>
      ({ '，': ',', '。': '.', '？': '?', '！': '!', '；': ';', '：': ':', '、': ',' })[m] ?? m,
    )
    .normalize('NFC');
}

function stripWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

interface WordUnit {
  /** Display text with protected phrases unlocked back to spaces. */
  text: string;
  /** Word weight (a locked protected phrase weighs its word count). */
  weight: number;
}

function lockProtectedPhrases(text: string): string {
  let out = text;
  const phrases = [...FILIPINO_PROTECTED_PHRASES].sort((a, b) => b.length - a.length);
  for (const phrase of phrases) {
    const re = new RegExp(
      phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'),
      'gi',
    );
    out = out.replace(re, (m) => m.replace(/\s+/g, '\u2060'));
  }
  return out;
}

function splitIntoWordUnits(text: string): WordUnit[] {
  const locked = lockProtectedPhrases(normalizeFilipinoText(text).trim());
  if (!locked) return [];
  return locked
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => ({
      text: token.replace(/\u2060/g, ' '),
      weight: token.split('\u2060').length,
    }));
}

export function countFilipinoWords(text: string): number {
  return String(text ?? '')
    .normalize('NFC')
    .split(/[\s\u2060]+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** Penalty for breaking between units[j-1] and units[j]; huge = invalid. */
function breakPenalty(units: ReadonlyArray<WordUnit>, j: number): number {
  if (j <= 0 || j >= units.length) return 0;
  const prev = units[j - 1]!.text;
  const nextFirst = stripWord(units[j]!.text.split(' ')[0] ?? '');
  const prevLast = stripWord(prev.split(' ').pop() ?? '');
  let penalty = 0;
  if (FILIPINO_ENCLITICS.has(nextFirst)) penalty += 100_000;
  if (FILIPINO_BAD_END.has(prevLast)) penalty += 100_000;
  if (SENTENCE_END_RE.test(prev)) penalty -= 400;
  else if (CLAUSE_END_RE.test(prev)) penalty -= 120;
  return penalty;
}

/**
 * DP-split one clause into balanced lines of at most `cap` words, preferring
 * punctuation boundaries and never stranding enclitics/function words when a
 * legal break exists. A single unit heavier than the cap gets its own line.
 */
function splitClauseBalanced(units: WordUnit[], cap: number): string[] {
  const totalWeight = units.reduce((sum, u) => sum + u.weight, 0);
  if (units.length === 0) return [];
  if (totalWeight <= cap) return [units.map((u) => u.text).join(' ')];

  const n = units.length;
  const prefix = [0];
  for (const u of units) prefix.push(prefix[prefix.length - 1]! + u.weight);
  const lineCount = Math.max(2, Math.ceil(totalWeight / cap));
  const target = totalWeight / lineCount;

  // dp[k][j] = best cost covering first j units in k lines.
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: lineCount + 1 }, () => Array(n + 1).fill(INF));
  const parent: number[][] = Array.from({ length: lineCount + 1 }, () => Array(n + 1).fill(-1));
  dp[0]![0] = 0;
  for (let k = 1; k <= lineCount; k++) {
    for (let j = k; j <= n; j++) {
      for (let i = j - 1; i >= k - 1; i--) {
        const weight = prefix[j]! - prefix[i]!;
        if (weight > cap && j - i > 1) break;
        if (dp[k - 1]![i] === INF) continue;
        if (k === lineCount && j !== n) continue;
        if (k < lineCount && j === n) continue;
        const cost =
          dp[k - 1]![i]! +
          (weight - target) ** 2 +
          (k < lineCount ? breakPenalty(units, j) : 0);
        if (cost < dp[k]![j]!) {
          dp[k]![j] = cost;
          parent[k]![j] = i;
        }
      }
    }
  }

  const cuts: Array<[number, number]> = [];
  if (dp[lineCount]![n] === INF) {
    // No legal tiling (e.g. every break is penalized past feasibility):
    // fall back to greedy packing so text is never dropped.
    let start = 0;
    let weight = 0;
    for (let j = 0; j < n; j++) {
      if (weight > 0 && weight + units[j]!.weight > cap) {
        cuts.push([start, j]);
        start = j;
        weight = 0;
      }
      weight += units[j]!.weight;
    }
    if (start < n) cuts.push([start, n]);
  } else {
    let j = n;
    for (let k = lineCount; k >= 1; k--) {
      const i = parent[k]![j]!;
      cuts.unshift([i, j]);
      j = i;
    }
  }
  return cuts.map(([i, j]) => units.slice(i, j).map((u) => u.text).join(' '));
}

export function cleanAndSplitFilipinoScript(
  rawText: string,
  maxUnitsPerLine: number,
  options: CleanScriptOptions = {},
): ScriptCleanResult {
  const cleanBlankAndTimestamps = options.cleanBlankAndTimestamps ?? true;
  const emojiMode = options.emojiMode ?? 'keep';
  const autoSplit = options.autoSplit ?? true;
  const preferPunctuationBreaks = options.preferPunctuationBreaks ?? true;

  const normalizedRaw = normalizeFilipinoText(rawText);
  const originalLineCount = normalizedRaw.split('\n').filter((l) => l.trim().length > 0).length;

  let unwrapped = normalizeSpreadsheetCellQuotes(normalizedRaw).normalize('NFC');
  if (emojiMode === 'strip') {
    unwrapped = unwrapped
      .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
      .replace(/[^\S\n]{2,}/g, ' ');
  }

  const rawLines = unwrapped.split('\n');
  const keptLines: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = (rawLines[i] ?? '').trim();
    if (!cleanBlankAndTimestamps) {
      if (trimmed.length > 0) keptLines.push(trimmed);
      continue;
    }
    if (!trimmed || trimmed === '"') continue;
    if (SRT_ARROW_TIMESTAMP_LINE_RE.test(trimmed) || SRT_SINGLE_TIMESTAMP_LINE_RE.test(trimmed)) {
      continue;
    }
    if (/^\d+$/.test(trimmed)) {
      const nextTrimmed = (rawLines[i + 1] ?? '').trim();
      if (SRT_ARROW_TIMESTAMP_LINE_RE.test(nextTrimmed)) continue;
    }
    keptLines.push(trimmed);
  }

  if (!autoSplit) {
    return {
      cleanedText: keptLines.join('\n'),
      lines: keptLines,
      zawgyiConverted: false,
      originalLineCount,
      outputLineCount: keptLines.length,
    };
  }

  const cap = Math.max(1, Math.floor(maxUnitsPerLine));
  const outputLines: string[] = [];
  for (const para of keptLines) {
    const units = splitIntoWordUnits(para);
    if (units.length === 0) continue;
    if (!preferPunctuationBreaks) {
      outputLines.push(...splitClauseBalanced(units, cap));
      continue;
    }
    // Split into clauses at sentence/clause punctuation first, then balance
    // each clause; short clauses stay intact instead of being re-merged.
    const clauses: WordUnit[][] = [];
    let current: WordUnit[] = [];
    for (const unit of units) {
      current.push(unit);
      if (SENTENCE_END_RE.test(unit.text) || CLAUSE_END_RE.test(unit.text)) {
        clauses.push(current);
        current = [];
      }
    }
    if (current.length > 0) clauses.push(current);
    for (const clause of clauses) {
      outputLines.push(...splitClauseBalanced(clause, cap));
    }
  }

  return {
    cleanedText: outputLines.join('\n'),
    lines: outputLines,
    zawgyiConverted: false,
    originalLineCount,
    outputLineCount: outputLines.length,
  };
}

export function wrapFilipinoLineForSrt(text: string, maxUnitsPerLine: number): string {
  const normalized = normalizeFilipinoText(text)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  if (!normalized) return '';
  const units = splitIntoWordUnits(normalized);
  const totalWeight = units.reduce((sum, u) => sum + u.weight, 0);
  const cap = Math.max(2, Math.floor(maxUnitsPerLine));
  if (units.length <= 1 || totalWeight <= cap) return normalized;

  const target = totalWeight / 2;
  let bestCut = 1;
  let bestScore = Number.POSITIVE_INFINITY;
  let leftWeight = 0;
  for (let cut = 1; cut < units.length; cut++) {
    leftWeight += units[cut - 1]!.weight;
    const score = (leftWeight - target) ** 2 + breakPenalty(units, cut);
    if (score < bestScore) {
      bestScore = score;
      bestCut = cut;
    }
  }
  const left = units.slice(0, bestCut).map((u) => u.text).join(' ');
  const right = units.slice(bestCut).map((u) => u.text).join(' ');
  return `${left}\n${right}`;
}

export function prepareFilipinoForAlignment(
  text: string,
  pronunciationDict: ReadonlyArray<PronunciationEntry>,
  ignoreParenthesizedNotes: boolean,
): string {
  let alignText = normalizeFilipinoText(text)
    .trim()
    .normalize('NFKC')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ');

  if (ignoreParenthesizedNotes) {
    const withoutParens = alignText.replace(/[(\uFF08][^()\uFF08\uFF09]{1,80}[)\uFF09]/g, ' ');
    if (/[\p{L}\p{N}]/u.test(withoutParens)) {
      alignText = withoutParens;
    }
  }

  if (pronunciationDict.length > 0) {
    alignText = applyPronunciationDict(alignText, pronunciationDict);
  }
  alignText = expandFilipinoNumbers(alignText);

  return alignText
    .replace(/[….,!?;:"“”‘’()[\]{}<>«»/\\|@#$%^&*_+=~`—–-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Romanize for Meta MMS-FA: lowercase ASCII tokens, ñ → ny, accents stripped,
 * digits expanded to spoken Tagalog, and the two spelling/pronunciation gaps
 * closed (standalone "ng" → "nang", "mga" → "manga").
 */
export function romanizeFilipinoForMms(text: string): string[] {
  const expanded = expandFilipinoNumbers(String(text ?? ''));
  const ascii = expanded
    .normalize('NFC')
    .replace(/ñ/g, 'ny')
    .replace(/Ñ/g, 'Ny')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!ascii) return [];
  return ascii
    .split(/\s+/)
    .map((tok) => tok.replace(/[^a-z']/g, '').replace(/^'+|'+$/g, ''))
    .filter((tok) => tok.length > 0)
    .map((tok) => (tok === 'ng' ? 'nang' : tok === 'mga' ? 'manga' : tok));
}

export const FILIPINO_LANGUAGE_PACK: LanguagePack = {
  id: 'fil',
  displayName: '菲律宾语 (Filipino)',
  nativeName: 'Filipino / Tagalog',
  defaultSyllablesPerSec: 2.5,
  defaultMaxSyllablesPerSegment: 20,

  normalizeText(raw: string): string {
    return normalizeFilipinoText(raw);
  },

  countUnits(text: string): number {
    return countFilipinoWords(text);
  },

  splitIntoUnits(text: string): string[] {
    return splitIntoWordUnits(text).map((u) => u.text);
  },

  cleanAndSplitScript(
    rawText: string,
    maxUnitsPerLine: number,
    options?: CleanScriptOptions,
  ): ScriptCleanResult {
    return cleanAndSplitFilipinoScript(rawText, maxUnitsPerLine, options);
  },

  wrapLineForSrt(text: string, maxUnitsPerLine: number): string {
    return wrapFilipinoLineForSrt(text, maxUnitsPerLine);
  },

  prepareForAlignment(
    text: string,
    pronunciationDict: ReadonlyArray<PronunciationEntry>,
    ignoreParenthesizedNotes: boolean,
  ): string {
    return prepareFilipinoForAlignment(text, pronunciationDict, ignoreParenthesizedNotes);
  },

  romanizeForMms(text: string): string[] {
    return romanizeFilipinoForMms(text);
  },
};
