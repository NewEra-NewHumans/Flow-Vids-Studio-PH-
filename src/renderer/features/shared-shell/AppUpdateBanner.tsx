import { useEffect, useState } from 'react';
import { Download, ExternalLink, Loader2, RotateCcw, X } from 'lucide-react';
import type { AppUpdateState } from '../../../shared/app-update';
import { getStudioBridge } from '../../state/useSubtitleStore';

/**
 * Online auto-update prompt. Download/install only run after an explicit
 * click here; 「稍后」 hides the banner for this session (the next launch
 * or 6-hour check will surface it again). macOS builds are unsigned, so
 * there the button opens the GitHub Release page instead of pretending
 * in-app install works.
 */
export function AppUpdateBanner() {
  const [state, setState] = useState<AppUpdateState>({ status: 'idle' });
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  useEffect(() => {
    const bridge = getStudioBridge();
    if (!bridge?.onAppUpdateState) return undefined;
    let cancelled = false;
    void bridge
      .appUpdateGetState()
      .then((initial) => {
        if (!cancelled) setState(initial);
      })
      .catch(() => undefined);
    const unsubscribe = bridge.onAppUpdateState((next) => {
      setState(next);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  if (state.status === 'idle') return null;
  const version = state.version;
  if (
    dismissedVersion !== null &&
    version === dismissedVersion &&
    state.status !== 'downloading'
  ) {
    return null;
  }

  const bridge = getStudioBridge();
  const dismiss = () => setDismissedVersion(version);

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-4 bottom-12 z-50 w-[360px] max-w-[90vw] rounded-md border border-blue-200 bg-white px-3.5 py-3 shadow-lg"
    >
      {state.status === 'available' && (
        <>
          <p className="text-xs leading-relaxed text-slate-800">
            发现新版 <span className="font-semibold">v{state.version}</span>
            {state.manualDownloadOnly
              ? '。macOS 版需到下载页手动下载新版安装包。'
              : '，可直接在软件内更新。'}
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="h-8 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              稍后
            </button>
            {state.manualDownloadOnly ? (
              <button
                type="button"
                onClick={() => void bridge?.appUpdateOpenReleasePage()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>去下载页</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void bridge?.appUpdateDownload()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>立即更新</span>
              </button>
            )}
          </div>
        </>
      )}

      {state.status === 'downloading' && (
        <>
          <p className="flex items-center gap-2 text-xs text-slate-800">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
            <span>
              正在下载新版 v{state.version}… {state.percent}%
            </span>
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-100">
            <div
              className="h-full rounded bg-blue-600 transition-all"
              style={{ width: `${state.percent}%` }}
            />
          </div>
        </>
      )}

      {state.status === 'downloaded' && (
        <>
          <p className="text-xs leading-relaxed text-slate-800">
            新版 <span className="font-semibold">v{state.version}</span>{' '}
            已下载完成，重启软件即可完成升级。
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={dismiss}
              className="h-8 rounded-md border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              稍后
            </button>
            <button
              type="button"
              onClick={() => void bridge?.appUpdateInstall()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>重启完成升级</span>
            </button>
          </div>
        </>
      )}

      {state.status === 'error' && (
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 text-xs leading-relaxed break-words text-slate-700">
            更新下载失败{state.version ? `（v${state.version}）` : ''}
            ，可稍后重试，或到下载页手动下载安装包。
          </p>
          <button
            type="button"
            onClick={() => void bridge?.appUpdateOpenReleasePage()}
            className="shrink-0 text-xs font-medium text-blue-700 hover:underline cursor-pointer"
          >
            去下载页
          </button>
          <button
            type="button"
            onClick={dismiss}
            aria-label="关闭更新提示"
            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
