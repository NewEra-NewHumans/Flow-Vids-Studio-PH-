// Pure app-update logic shared by main process, renderer, and tests.
// The actual electron-updater wiring lives in src/desktop/app-updater.ts;
// everything decision-shaped (version comparison, prompt state transitions,
// platform behaviour) is here so it can be unit-tested offline.

export const APP_UPDATE_RELEASES_LATEST_URL =
  'https://github.com/NewEra-NewHumans/Flow-Vids-Studio-PH-/releases/latest';

export type AppUpdateState =
  | { status: 'idle' }
  | {
      status: 'available';
      version: string;
      /** macOS builds are unsigned, so in-app install is blocked by the OS;
       *  the UI must send the user to the Release page instead. */
      manualDownloadOnly: boolean;
    }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'downloaded'; version: string }
  | { status: 'error'; version: string | null; message: string };

export type AppUpdateEvent =
  | { type: 'update-available'; version: string; platform: string }
  | { type: 'update-not-available' }
  | { type: 'download-started'; version: string }
  | { type: 'download-progress'; percent: number }
  | { type: 'update-downloaded'; version: string }
  | { type: 'error'; message: string }
  | { type: 'dismissed' };

export const INITIAL_APP_UPDATE_STATE: AppUpdateState = { status: 'idle' };

/** macOS auto-install requires code signing; this app ships unsigned. */
export function isManualDownloadOnlyPlatform(platform: string): boolean {
  return platform === 'darwin';
}

function parseVersionParts(version: string): number[] | null {
  const cleaned = version.trim().replace(/^v/i, '');
  // Strip prerelease/build suffixes; releases here are plain x.y.z.
  const core = cleaned.split('-')[0]?.split('+')[0] ?? '';
  if (!core) return null;
  const parts = core.split('.').map((part) => {
    if (!/^\d+$/.test(part)) return Number.NaN;
    return Number.parseInt(part, 10);
  });
  if (parts.some((part) => Number.isNaN(part))) return null;
  return parts;
}

/**
 * Compare two dotted numeric versions. Returns >0 when `a` is newer than
 * `b`, <0 when older, 0 when equal or when either side is unparseable
 * (fail-closed: never prompt for an update we cannot reason about).
 */
export function compareVersions(a: string, b: string): number {
  const partsA = parseVersionParts(a);
  const partsB = parseVersionParts(b);
  if (!partsA || !partsB) return 0;
  const length = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (partsA[i] ?? 0) - (partsB[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.min(100, Math.max(0, Math.round(percent)));
}

/**
 * Prompt state machine. Invariants:
 * - A downloaded update is never downgraded back to "available" by a later
 *   periodic check for the same version.
 * - Download progress only applies while downloading (stale progress events
 *   after completion/error are ignored).
 * - Errors keep the version context when known so the UI can offer a retry
 *   via the Release page instead of silently vanishing.
 */
export function reduceAppUpdateState(
  state: AppUpdateState,
  event: AppUpdateEvent,
): AppUpdateState {
  switch (event.type) {
    case 'update-available': {
      if (
        (state.status === 'downloaded' || state.status === 'downloading') &&
        compareVersions(event.version, state.version) <= 0
      ) {
        return state;
      }
      return {
        status: 'available',
        version: event.version,
        manualDownloadOnly: isManualDownloadOnlyPlatform(event.platform),
      };
    }
    case 'update-not-available':
      return state.status === 'idle' || state.status === 'error'
        ? INITIAL_APP_UPDATE_STATE
        : state;
    case 'download-started':
      return { status: 'downloading', version: event.version, percent: 0 };
    case 'download-progress':
      if (state.status !== 'downloading') return state;
      return { ...state, percent: clampPercent(event.percent) };
    case 'update-downloaded':
      return { status: 'downloaded', version: event.version };
    case 'error': {
      const version =
        state.status === 'available' ||
        state.status === 'downloading' ||
        state.status === 'downloaded'
          ? state.version
          : null;
      return { status: 'error', version, message: event.message };
    }
    case 'dismissed':
      // "稍后" hides the prompt; a downloaded update stays installable via
      // the next periodic check re-emitting availability, so only clear
      // non-downloaded states here. Renderer keeps its own dismissed flag
      // for the downloaded banner.
      return state.status === 'downloaded' ? state : INITIAL_APP_UPDATE_STATE;
    default:
      return state;
  }
}
