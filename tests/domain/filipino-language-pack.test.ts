import { describe, expect, it } from 'vitest';
import {
  FILIPINO_ENCLITICS,
  FILIPINO_LANGUAGE_PACK,
  cleanAndSplitFilipinoScript,
  expandFilipinoNumbers,
  filipinoNumberWords,
  romanizeFilipinoForMms,
  wrapFilipinoLineForSrt,
} from '../../src/domain/language-packs/filipino.js';
import {
  canonicalLanguageId,
  getLanguagePack,
  listLanguagePacks,
} from '../../src/domain/language-packs/registry.js';
import { splitScriptIntoSegments } from '../../src/domain/script-splitter.js';
import {
  cleanAndSplitTextWithPreset,
  resolveSubtitlePreset,
} from '../../src/domain/subtitle-presets.js';
import { detectTtsLanguage } from '../../src/infrastructure/media/tts-synthesizer.js';
import { findModelSpec } from '../../src/shared/platform-models.js';
import {
  DEFAULT_PROMPT_TEMPLATES,
  DEFAULT_STUDIO_SETTINGS,
  DEFAULT_SUBTITLE_PRESETS,
} from '../../src/shared/types.js';

const strip = (w: string) =>
  w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

describe('Filipino (Tagalog/Taglish) language pack', () => {
  it('registers fil with tl alias and lists it once in pickers', () => {
    expect(getLanguagePack('fil').id).toBe('fil');
    expect(getLanguagePack('tl').id).toBe('fil');
    expect(getLanguagePack('tl-PH').id).toBe('fil');
    expect(getLanguagePack('fil-PH').id).toBe('fil');
    expect(canonicalLanguageId('tl-PH')).toBe('fil');
    expect(listLanguagePacks().filter((p) => p.id === 'fil')).toHaveLength(1);
    expect(FILIPINO_LANGUAGE_PACK.displayName).toContain('菲律宾语');
    expect(FILIPINO_LANGUAGE_PACK.defaultSyllablesPerSec).toBe(2.5);
    expect(FILIPINO_LANGUAGE_PACK.defaultMaxSyllablesPerSegment).toBe(20);
  });

  it('counts words and keeps Taglish intact', () => {
    expect(FILIPINO_LANGUAGE_PACK.countUnits('Kumusta po kayo ngayon?')).toBe(4);
    expect(FILIPINO_LANGUAGE_PACK.countUnits('Mag-subscribe na po kayo sa channel!')).toBe(6);
    expect(FILIPINO_LANGUAGE_PACK.normalizeText('Kumusta，mga kapatid。')).toBe(
      'Kumusta,mga kapatid.',
    );
  });

  it('never starts a split line with an enclitic or ends one with a function word', () => {
    const script =
      'Ang Panginoon ay mabuti sa lahat ng panahon at ang Kanyang pag-ibig ay hindi nagbabago ' +
      'kahit kailan kaya magtiwala po tayo sa Kanya nang buong puso ngayon at magpakailanman';
    const { lines } = cleanAndSplitFilipinoScript(script, 8);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(FILIPINO_LANGUAGE_PACK.countUnits(line)).toBeLessThanOrEqual(8);
    }
    for (const line of lines.slice(1)) {
      expect(FILIPINO_ENCLITICS.has(strip(line.split(' ')[0]!))).toBe(false);
    }
    // No words dropped or reordered.
    expect(lines.join(' ')).toBe(script);
  });

  it('does not split protected phrases across lines', () => {
    const script =
      'Tanggapin natin ang Banal na Espiritu Santo sa ating puso at hayaan nating ' +
      'gabayan Niya ang bawat hakbang ng ating buhay araw-araw';
    const { lines } = cleanAndSplitFilipinoScript(script, 6);
    const joined = lines.join(' | ');
    expect(joined).not.toMatch(/Banal na \|/);
    expect(joined).not.toMatch(/\| Espiritu/);
    expect(lines.join(' ')).toBe(script);
  });

  it('wraps SRT cues onto two balanced lines without stranding enclitics', () => {
    const wrapped = wrapFilipinoLineForSrt(
      'Magtiwala po tayo sa Panginoon nang buong puso at huwag tayong matakot',
      8,
    );
    const parts = wrapped.split('\n');
    expect(parts).toHaveLength(2);
    expect(FILIPINO_ENCLITICS.has(strip(parts[1]!.split(' ')[0]!))).toBe(false);
  });

  it('expands digits and scripture refs into spoken Tagalog for alignment', () => {
    expect(filipinoNumberWords(16)).toBe('labing-anim');
    expect(filipinoNumberWords(2026)).toBe('dalawang libo at dalawampu\'t anim');
    expect(expandFilipinoNumbers('Juan 3:16')).toBe(
      'Juan kabanata tatlo, talata labing-anim',
    );
    const prepared = FILIPINO_LANGUAGE_PACK.prepareForAlignment(
      'Basahin po natin ang Juan 3:16 ngayon (tumayo ang lahat).',
      [],
      true,
    );
    expect(prepared).toContain('kabanata tatlo talata labing anim');
    expect(prepared).not.toContain('tumayo');
    expect(prepared).not.toMatch(/\d/);
  });

  it('romanizes for MMS-FA with ng→nang, mga→manga, ñ→ny', () => {
    expect(romanizeFilipinoForMms('Ang mga anak ng Diyos')).toEqual([
      'ang',
      'manga',
      'anak',
      'nang',
      'diyos',
    ]);
    expect(romanizeFilipinoForMms('Niño')).toEqual(['ninyo']);
    for (const token of romanizeFilipinoForMms('Kumusta po, mga kapatid! 2026')) {
      expect(token).toMatch(/^[a-z']+$/);
    }
  });

  it('splits a Filipino script into model segments within the word cap', () => {
    const spec = findModelSpec('omni_1_2_flash');
    const result = splitScriptIntoSegments({
      rawScript:
        'Kumusta po sa inyong lahat. Ngayon ay pag-uusapan natin ang kabutihan ng Panginoon ' +
        'at kung paano Niya tayo ginagabayan sa bawat araw ng ating buhay dito sa mundo. ' +
        'Kaya huwag po tayong matakot dahil kasama natin Siya sa lahat ng panahon.',
      languageId: 'fil',
      maxSyllablesPerSegment: FILIPINO_LANGUAGE_PACK.defaultMaxSyllablesPerSegment,
      syllablesPerSec: FILIPINO_LANGUAGE_PACK.defaultSyllablesPerSec,
      modelSpec: spec,
      resolution: '720p',
      outputsPerPrompt: 1,
    });
    expect(result.segments.length).toBeGreaterThanOrEqual(2);
    for (const segment of result.segments) {
      expect(segment.syllableCount).toBeLessThanOrEqual(20);
      expect(segment.targetDurationSec).toBeGreaterThanOrEqual(3);
    }
  });

  it('ships Filipino prompt templates and a subtitle preset wired to the pack', () => {
    const filTemplates = DEFAULT_PROMPT_TEMPLATES.filter((t) => t.languageId === 'fil');
    expect(filTemplates.map((t) => t.id)).toEqual([
      'tpl_fil_general',
      'tpl_fil_stage',
      'tpl_fil_walking',
      'tpl_fil_closed_eyes',
    ]);
    for (const tpl of filTemplates) {
      expect(tpl.body).toContain('{{segment_text}}');
      expect(tpl.body).toContain('Filipino / Tagalog');
    }

    const preset = DEFAULT_SUBTITLE_PRESETS.find((p) => p.id === 'preset_fil_general')!;
    expect(preset.languageId).toBe('fil');
    expect(preset.segmentSplitDefaults).toEqual({ maxUnitsPerSegment: 20, unitsPerSec: 2.5 });
    expect(preset.pronunciationDict).toEqual([]);

    // tl-tagged projects resolve to the fil preset, and preset cleaning uses
    // the Filipino splitter (enclitic-safe), not the generic one.
    const resolved = resolveSubtitlePreset(DEFAULT_STUDIO_SETTINGS, null, 'tl-PH');
    expect(resolved.id).toBe('preset_fil_general');
    const cleaned = cleanAndSplitTextWithPreset(
      'Magtiwala po tayo sa Panginoon nang buong puso at huwag tayong matakot kailanman',
      preset,
    );
    for (const line of cleaned.lines.slice(1)) {
      expect(FILIPINO_ENCLITICS.has(strip(line.split(' ')[0]!))).toBe(false);
    }
  });

  it('maps Filipino TTS requests to the Google tl voice', () => {
    expect(detectTtsLanguage('Kumusta po', 'fil')).toBe('tl');
    expect(detectTtsLanguage('Kumusta po', 'tl-PH')).toBe('tl');
    expect(detectTtsLanguage('Kumusta po', 'fil-PH')).toBe('tl');
  });
});
