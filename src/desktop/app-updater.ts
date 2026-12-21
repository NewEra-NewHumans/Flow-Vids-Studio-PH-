import { app, shell } from 'electron';
// electron-updater is CommonJS and exposes `autoUpdater` via an exports
// getter that Node's ESM loader cannot statically detect, so a named
// import (`import { autoUpdater }`) crashes the main process at load
// time in packaged builds (v1.1.4). Default-import and destructure.
import electronUpdater from 'electron-updater';
import type { AppUpdater as ElectronAutoUpdater } from 'electron-updater';
import {
  APP_UPDATE_RELEASES_LATEST_URL,
  INITIAL_APP_UPDATE_STATE,
  isManualDownloadOnlyPlatform,
  reduceAppUpdateState,
  type AppUpdateEvent,
  type AppUpdateState,
} from '../shared/app-update.js';

const FIRST_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Online auto-update against GitHub Releases
 * (NewEra-NewHumans/Flow-Vids-Studio-PH-, configured via `publish` in
 * electron-builder.yml, which bakes app-update.yml into packaged builds).
 *
 * Behaviour contract:
 * - Packaged builds only; dev runs never check.
 * - Never downloads without the user clicking 「立即更新」
 *   (autoDownload = false), never installs on quit behind their back
 *   (autoInstallOnAppQuit = false); restart is an explicit button.
 * - macOS builds are unsigned, so the OS would block in-app install.
 *   There we only detect and point at the Release page — never pretend
 *   the in-app path works.
 * - Check failures are log-only (offline use must stay quiet); download
 *   failures surface as a dismissible in-app notice.
 */
export class AppUpdater {
  private state: AppUpdateState = INITIAL_APP_UPDATE_STATE;
  private timers: NodeJS.Timeout[] = [];
  private started = false;
  private updater: ElectronAutoUpdater | null = null;

  public constructor(
    private readonly emitState: (state: AppUpdateState) => void,
    private readonly prepareForInstall: () => Promise<void>,
  ) {}

  public getState(): AppUpdateState {
    return this.state;
  }

  public start(): void {
    if (this.started || !app.isPackaged) return;
    this.started = true;

    // Auto-update must never take the app down: any failure to load or
    // initialise the updater is log-only and the app opens normally.
    try {
      const { autoUpdater } = electronUpdater;
      this.updater = autoUpdater;

      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      autoUpdater.logger = {
        info: (message: unknown) => console.info('[app-updater]', message),
        warn: (message: unknown) => console.warn('[app-updater]', message),
        error: (message: unknown) => console.error('[app-updater]', message),
        debug: () => undefined,
      };

      autoUpdater.on('update-available', (info) => {
        this.dispatch({
          type: 'update-available',
          version: info.version,
          platform: process.platform,
        });
      });
      autoUpdater.on('update-not-available', () => {
        this.dispatch({ type: 'update-not-available' });
      });
      autoUpdater.on('download-progress', (progress) => {
        this.dispatch({ type: 'download-progress', percent: progress.percent });
      });
      autoUpdater.on('update-downloaded', (info) => {
        this.dispatch({ type: 'update-downloaded', version: info.version });
      });
      autoUpdater.on('error', (err) => {
        console.error('[app-updater] error:', err);
        // Only bother the user when a download they asked for failed.
        // Periodic check failures (offline, rate limit) stay in the log.
        if (this.state.status === 'downloading') {
          this.dispatch({
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      });

      const firstCheck = setTimeout(() => {
        void this.checkForUpdates();
      }, FIRST_CHECK_DELAY_MS);
      firstCheck.unref?.();
      const interval = setInterval(() => {
        void this.checkForUpdates();
      }, CHECK_INTERVAL_MS);
      interval.unref?.();
      this.timers = [firstCheck, interval];
    } catch (err) {
      console.error('[app-updater] init failed, auto-update disabled:', err);
      this.updater = null;
      this.timers = [];
    }
  }

  public stop(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.timers = [];
  }

  private async checkForUpdates(): Promise<void> {
    if (!app.isPackaged) return;
    // Don't re-check mid-download or after a download is ready to install.
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') {
      return;
    }
    try {
      await this.updater?.checkForUpdates();
    } catch (err) {
      console.error('[app-updater] check failed:', err);
    }
  }

  /** User clicked 「立即更新」. On macOS this opens the Release page. */
  public async downloadUpdate(): Promise<void> {
    if (isManualDownloadOnlyPlatform(process.platform)) {
      await this.openReleasePage();
      return;
    }
    if (this.state.status !== 'available' && this.state.status !== 'error') {
      return;
    }
    const version =
      this.state.status === 'available' ? this.state.version : this.state.version;
    if (!version) return;
    this.dispatch({ type: 'download-started', version });
    try {
      if (!this.updater) throw new Error('auto-updater unavailable');
      await this.updater.downloadUpdate();
    } catch (err) {
      console.error('[app-updater] download failed:', err);
      this.dispatch({
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** User clicked 「重启完成升级」. */
  public async installUpdate(): Promise<void> {
    if (this.state.status !== 'downloaded') return;
    // Let main run its normal resource cleanup first; prepareForInstall
    // also flags before-quit to let quitAndInstall through.
    await this.prepareForInstall();
    this.updater?.quitAndInstall(false, true);
  }

  public async openReleasePage(): Promise<void> {
    await shell.openExternal(APP_UPDATE_RELEASES_LATEST_URL);
  }

  private dispatch(event: AppUpdateEvent): void {
    const next = reduceAppUpdateState(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.emitState(next);
  }
}
