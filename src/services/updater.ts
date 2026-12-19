import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';
import { isTauriEnvironment, mailApi } from './mailApi';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
}

export interface UpdateDownloadProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
}

export interface PendingAppUpdate extends UpdateInfo {
  downloadAndInstall: (onProgress?: (p: UpdateDownloadProgress) => void) => Promise<void>;
  close: () => Promise<void>;
}

export const FALLBACK_APP_VERSION = '0.1.10';

function normalizeUpdaterProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('://')) return trimmed;
  return `http://${trimmed}`;
}

export async function getCurrentAppVersion(): Promise<string> {
  if (!isTauriEnvironment()) return FALLBACK_APP_VERSION;
  try {
    return await getVersion();
  } catch {
    return FALLBACK_APP_VERSION;
  }
}

export async function checkForAppUpdate(opts?: {
  proxy?: string | null;
  timeoutMs?: number;
}): Promise<PendingAppUpdate | null> {
  if (!isTauriEnvironment()) return null;

  const rawProxy = opts?.proxy?.trim() ?? '';
  const lowProxy = rawProxy.toLowerCase();
  let resolvedProxy: string | undefined;
  if (!rawProxy || lowProxy === 'system' || lowProxy === 'auto') {
    const sysProxy = await mailApi.systemProxyDetect();
    resolvedProxy = sysProxy ? normalizeUpdaterProxyUrl(sysProxy) : undefined;
  } else {
    resolvedProxy = normalizeUpdaterProxyUrl(rawProxy);
  }

  const update = await check({
    timeout: opts?.timeoutMs ?? 20000,
    ...(resolvedProxy ? { proxy: resolvedProxy } : {}),
  });

  if (!update) return null;

  return {
    version: update.version,
    currentVersion: update.currentVersion,
    date: update.date,
    body: update.body,
    close: () => update.close(),
    downloadAndInstall: async (onProgress) => {
      let downloaded = 0;
      let total: number | null = null;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? null;
          onProgress?.({ downloaded: 0, total, percent: total ? 0 : null });
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength;
          const percent =
            total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
          onProgress?.({ downloaded, total, percent });
        } else if (event.event === 'Finished') {
          onProgress?.({ downloaded, total, percent: 100 });
        }
      });
      await invoke('app_prepare_relaunch');
      await relaunch();
    },
  };
}
