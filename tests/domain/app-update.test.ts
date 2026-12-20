import { describe, expect, it } from 'vitest';
import {
  INITIAL_APP_UPDATE_STATE,
  compareVersions,
  isManualDownloadOnlyPlatform,
  isNewerVersion,
  reduceAppUpdateState,
  type AppUpdateState,
} from '../../src/shared/app-update.js';

describe('app update version comparison', () => {
  it('orders plain x.y.z versions numerically, not lexicographically', () => {
    expect(compareVersions('1.1.4', '1.1.3')).toBeGreaterThan(0);
    expect(compareVersions('1.1.10', '1.1.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('1.1.4', '1.1.4')).toBe(0);
    expect(isNewerVersion('2.0.0', '1.9.9')).toBe(true);
    expect(isNewerVersion('1.1.3', '1.1.4')).toBe(false);
  });

  it('tolerates a leading v and missing parts', () => {
    expect(isNewerVersion('v1.1.4', '1.1.3')).toBe(true);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(isNewerVersion('1.2.1', '1.2')).toBe(true);
  });

  it('fails closed on unparseable versions (never prompts)', () => {
    expect(compareVersions('latest', '1.1.3')).toBe(0);
    expect(isNewerVersion('', '1.1.3')).toBe(false);
    expect(isNewerVersion('1.1.x', '1.1.3')).toBe(false);
  });
});

describe('app update prompt state machine', () => {
  it('available → downloading → progress → downloaded', () => {
    let state: AppUpdateState = reduceAppUpdateState(INITIAL_APP_UPDATE_STATE, {
      type: 'update-available',
      version: '1.1.4',
      platform: 'win32',
    });
    expect(state).toEqual({
      status: 'available',
      version: '1.1.4',
      manualDownloadOnly: false,
    });

    state = reduceAppUpdateState(state, {
      type: 'download-started',
      version: '1.1.4',
    });
    expect(state).toEqual({ status: 'downloading', version: '1.1.4', percent: 0 });

    state = reduceAppUpdateState(state, { type: 'download-progress', percent: 42.6 });
    expect(state).toEqual({ status: 'downloading', version: '1.1.4', percent: 43 });

    state = reduceAppUpdateState(state, {
      type: 'update-downloaded',
      version: '1.1.4',
    });
    expect(state).toEqual({ status: 'downloaded', version: '1.1.4' });
  });

  it('marks macOS as manual-download-only (unsigned build)', () => {
    expect(isManualDownloadOnlyPlatform('darwin')).toBe(true);
    expect(isManualDownloadOnlyPlatform('win32')).toBe(false);
    const state = reduceAppUpdateState(INITIAL_APP_UPDATE_STATE, {
      type: 'update-available',
      version: '1.1.4',
      platform: 'darwin',
    });
    expect(state).toEqual({
      status: 'available',
      version: '1.1.4',
      manualDownloadOnly: true,
    });
  });

  it('periodic re-check never downgrades a downloaded update', () => {
    const downloaded: AppUpdateState = { status: 'downloaded', version: '1.1.4' };
    expect(
      reduceAppUpdateState(downloaded, {
        type: 'update-available',
        version: '1.1.4',
        platform: 'win32',
      }),
    ).toBe(downloaded);
    expect(
      reduceAppUpdateState(downloaded, { type: 'update-not-available' }),
    ).toBe(downloaded);
    // A genuinely newer release still replaces it.
    expect(
      reduceAppUpdateState(downloaded, {
        type: 'update-available',
        version: '1.1.5',
        platform: 'win32',
      }),
    ).toEqual({ status: 'available', version: '1.1.5', manualDownloadOnly: false });
  });

  it('ignores stale progress and clamps percent', () => {
    expect(
      reduceAppUpdateState(INITIAL_APP_UPDATE_STATE, {
        type: 'download-progress',
        percent: 50,
      }),
    ).toBe(INITIAL_APP_UPDATE_STATE);
    const downloading: AppUpdateState = {
      status: 'downloading',
      version: '1.1.4',
      percent: 10,
    };
    expect(
      reduceAppUpdateState(downloading, { type: 'download-progress', percent: 140 }),
    ).toEqual({ status: 'downloading', version: '1.1.4', percent: 100 });
    expect(
      reduceAppUpdateState(downloading, {
        type: 'download-progress',
        percent: Number.NaN,
      }),
    ).toEqual({ status: 'downloading', version: '1.1.4', percent: 0 });
  });

  it('download error keeps version context; dismiss clears non-downloaded', () => {
    const downloading: AppUpdateState = {
      status: 'downloading',
      version: '1.1.4',
      percent: 80,
    };
    const errored = reduceAppUpdateState(downloading, {
      type: 'error',
      message: 'network reset',
    });
    expect(errored).toEqual({
      status: 'error',
      version: '1.1.4',
      message: 'network reset',
    });
    expect(reduceAppUpdateState(errored, { type: 'dismissed' })).toEqual(
      INITIAL_APP_UPDATE_STATE,
    );
    const downloaded: AppUpdateState = { status: 'downloaded', version: '1.1.4' };
    expect(reduceAppUpdateState(downloaded, { type: 'dismissed' })).toBe(downloaded);
  });
});
