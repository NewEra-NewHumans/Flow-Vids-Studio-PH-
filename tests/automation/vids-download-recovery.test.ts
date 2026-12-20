import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { isTrustedMediaDownloadUrl } from '../../extension/download-controller.js';
import {
  buildVidsPollScript,
  buildVidsScanCardsScript,
} from '../../src/infrastructure/automation/vids/vids-scripts.js';

// Regression: Maria 2026-12-20 — Vids clip generated but never auto-downloaded.
// Finished thumbnails may expose the https src only via <source>/data-* or not
// at all until hover; the old code read only video.currentSrc/src and marked
// src-less finished cards as still generating, blocking claim/download.

function fakeCard(opts: {
  gid: string;
  video?: Record<string, unknown> | null;
  attrs?: Record<string, string>;
  className?: string;
}) {
  const attrs = new Map(Object.entries(opts.attrs ?? {}));
  attrs.set('data-generation-id', opts.gid);
  return {
    isConnected: true,
    tagName: 'DIV',
    classList: { contains: (c: string) => (opts.className ?? '').includes(c) },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    querySelector: (sel: string) => (sel === 'video' ? (opts.video ?? null) : null),
    dispatchEvent: () => true,
  };
}

function pollWith(cards: unknown[]) {
  return runInNewContext(
    buildVidsPollScript({ genIds: [], videoSrcs: [], failedCount: 0 }),
    {
      document: {
        querySelectorAll: (sel: string) =>
          sel.includes('[data-generation-id]') ? cards : [],
      },
      MouseEvent: class { constructor(public type: string) {} },
    },
  ) as { ready: boolean; mediaId: string | null; url: string | null };
}

describe('Vids finished-clip download recovery', () => {
  it('poll finds https src on <source> when video.currentSrc is a blob preview', () => {
    const card = fakeCard({
      gid: 'gen_src',
      video: {
        currentSrc: 'blob:https://docs.google.com/abc',
        getAttribute: () => null,
        querySelector: (sel: string) =>
          sel === 'source'
            ? { getAttribute: () => 'https://lh3.googleusercontent.com/vids/gen_src.mp4' }
            : null,
        dispatchEvent: () => true,
      },
    });
    const res = pollWith([card]);
    expect(res.ready).toBe(true);
    expect(res.mediaId).toBe('gen_src');
    expect(res.url).toBe('https://lh3.googleusercontent.com/vids/gen_src.mp4');
  });

  it('poll finds https src in card data-download-url when no video src loaded', () => {
    const card = fakeCard({
      gid: 'gen_data',
      video: { currentSrc: '', getAttribute: () => null, querySelector: () => null, dispatchEvent: () => true },
      attrs: { 'data-download-url': 'https://drive.google.com/uc?id=gen_data' },
    });
    const res = pollWith([card]);
    expect(res.ready).toBe(true);
    expect(res.url).toBe('https://drive.google.com/uc?id=gen_data');
  });

  it('scan does not mark a finished src-less card as still generating', () => {
    const card = fakeCard({
      gid: 'gen_done',
      className:
        'appsDocsAiGenerativeaiVideoUiSidebarWizSuccessfulvideogenerationthumbnailVideoGenerationThumbnailWithPromptContainer',
      video: { currentSrc: 'blob:https://docs.google.com/xyz', getAttribute: () => null, querySelector: () => null, dispatchEvent: () => true },
    });
    const res = runInNewContext(buildVidsScanCardsScript(24), {
      document: {
        querySelectorAll: (sel: string) =>
          sel.includes('[data-generation-id]') ? [card] : [],
        querySelector: () => null,
      },
      location: { href: 'https://docs.google.com/videos/d/doc-1/edit' },
      MouseEvent: class { constructor(public type: string) {} },
    }) as { cards: Array<{ generationId: string; inProgress: boolean; videoSrc: string | null }> };
    expect(res.cards).toHaveLength(1);
    expect(res.cards[0]!.generationId).toBe('gen_done');
    expect(res.cards[0]!.inProgress).toBe(false);
    expect(res.cards[0]!.videoSrc).toBeNull();
  });

  it('download trust list covers Vids media hosts but not arbitrary sites', () => {
    expect(isTrustedMediaDownloadUrl('https://drive.google.com/uc?id=x')).toBe(true);
    expect(isTrustedMediaDownloadUrl('https://lh3.google.com/vids/x.mp4')).toBe(true);
    expect(isTrustedMediaDownloadUrl('https://lh3.googleusercontent.com/vids/x.mp4')).toBe(true);
    expect(isTrustedMediaDownloadUrl('https://docs.google.com/videos/x.mp4')).toBe(true);
    expect(isTrustedMediaDownloadUrl('https://evil.example.com/x.mp4')).toBe(false);
    expect(isTrustedMediaDownloadUrl('http://drive.google.com/uc?id=x')).toBe(false);
  });
});
