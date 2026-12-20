import { create } from 'zustand';
import { isTauriEnvironment, mailApi } from '../services/mailApi';
import {
  checkForAppUpdate,
  FALLBACK_APP_VERSION,
  getCurrentAppVersion,
  type PendingAppUpdate,
  type UpdateDownloadProgress,
  type UpdateInfo,
} from '../services/updater';
import { applyThemeDom, transitionThemeWithErosion } from '../utils/themeTransition';
import type {
  AccountSummary,
  AppSettings,
  CategoryFilter,
  FolderRole,
  FolderSummary,
  MessageCategory,
  MessageDetail,
  MessageSummary,
} from '../types/mail';

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'up_to_date'
  | 'error';

interface MailState {
  initialized: boolean;
  appVersion: string;
  updateStatus: AppUpdateStatus;
  availableUpdate: UpdateInfo | null;
  updateProgress: UpdateDownloadProgress;
  updateError: string | null;
  updateProxyUrl: string;
  settings: AppSettings;
  accounts: AccountSummary[];
  folders: FolderSummary[];
  selectedAccountId: string | null;
  selectedFolderRole: FolderRole;
  selectedCategory: CategoryFilter;
  unreadOnly: boolean;
  flaggedOnly: boolean;
  searchKeyword: string;
  searchResults: MessageSummary[] | null;
  searchLatencyMs: number | null;
  messages: MessageSummary[];
  totalMessages: number;
  hasMore: boolean;
  categoryCounts: Record<MessageCategory, number>;
  selectedMessageId: string | null;
  selectedMessageDetail: MessageDetail | null;
  detailLoading: boolean;
  loadingList: boolean;
  syncing: boolean;
  syncingAccountId: string | null;
  markingAllRead: boolean;
  deletingMessages: boolean;
  allowRemoteImagesByMsgId: Record<string, boolean>;
  toast: string | null;

  init: () => Promise<void>;
  refreshData: () => Promise<void>;
  selectScope: (
    accountId: string | null,
    folderRole: FolderRole,
    opts?: { flaggedOnly?: boolean },
  ) => Promise<void>;
  setCategory: (category: CategoryFilter) => Promise<void>;
  setUnreadOnly: (unreadOnly: boolean) => Promise<void>;
  selectMessage: (id: string) => Promise<void>;
  toggleMessageUnread: (id: string, nextUnread?: boolean) => Promise<void>;
  markAllRead: () => Promise<void>;
  toggleMessageFlagged: (id: string) => Promise<void>;
  moveMessage: (id: string, targetFolder: FolderRole) => Promise<void>;
  bulkDeleteMessages: (ids: string[], permanent?: boolean) => Promise<number>;
  emptyTrash: () => Promise<number>;
  loadMoreMessages: () => Promise<void>;
  runSearch: (keyword: string) => Promise<void>;
  clearSearch: () => void;
  allowRemoteImagesForMessage: (id: string) => void;
  revokeRemoteImagesForMessage: (id: string) => void;
  setPaneWidths: (sidebarWidth: number, listWidth: number) => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setThemeWithTransition: (theme: AppSettings['theme']) => Promise<void>;
  reorderAccounts: (orderedIds: string[]) => Promise<void>;
  reorderCategories: (categoryOrder: MessageCategory[]) => Promise<void>;
  setDemoMode: (enabled: boolean) => Promise<void>;
  syncNow: (accountId?: string | null) => Promise<void>;
  showToast: (msg: string) => void;
  setUpdateProxyUrl: (url: string) => void;
  checkForUpdate: (opts?: { silent?: boolean; proxy?: string | null }) => Promise<void>;
  installAvailableUpdate: () => Promise<void>;
}

const EMPTY_COUNTS: Record<MessageCategory, number> = {
  primary: 0,
  transactions: 0,
  updates: 0,
  promotions: 0,
};

export const applyThemeClass = applyThemeDom;

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pendingUpdateRef: PendingAppUpdate | null = null;
let startupUpdateCheckScheduled = false;
let manualSyncAddedCount = 0;
const MIN_SYNC_VISUAL_MS = 550;
const UPDATE_PROXY_STORAGE_KEY = 'openmail.updateProxy.v1';

function loadStoredUpdateProxy(): string {
  try {
    return localStorage.getItem(UPDATE_PROXY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

const EMPTY_PROGRESS: UpdateDownloadProgress = {
  downloaded: 0,
  total: null,
  percent: null,
};

export const useMailStore = create<MailState>((set, get) => ({
  initialized: false,
  appVersion: FALLBACK_APP_VERSION,
  updateStatus: 'idle',
  availableUpdate: null,
  updateProgress: { ...EMPTY_PROGRESS },
  updateError: null,
  updateProxyUrl: loadStoredUpdateProxy(),
  settings: {
    theme: 'system',
    sidebarWidth: 268,
    listWidth: 376,
    minimizeToTrayOnClose: true,
    previewWin11Controls: false,
    demoMode: false,
    gmailClientIdConfigured: false,
    gmailClientIdPreview: null,
    vaultPinConfigured: false,
    autoLoadRemoteImages: false,
    defaultSendAccountId: null,
    activeAiProviderId: null,
    aiProviders: [],
    categoryOrder: ['primary', 'transactions', 'updates', 'promotions'],
  },
  accounts: [],
  folders: [],
  selectedAccountId: null,
  selectedFolderRole: 'inbox',
  selectedCategory: 'all',
  unreadOnly: false,
  flaggedOnly: false,
  searchKeyword: '',
  searchResults: null,
  searchLatencyMs: null,
  messages: [],
  totalMessages: 0,
  hasMore: false,
  categoryCounts: { ...EMPTY_COUNTS },
  selectedMessageId: null,
  selectedMessageDetail: null,
  detailLoading: false,
  loadingList: false,
  syncing: false,
  syncingAccountId: null,
  markingAllRead: false,
  deletingMessages: false,
  allowRemoteImagesByMsgId: {},
  toast: null,

  showToast: (msg: string) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = setTimeout(() => set({ toast: null }), 3500);
  },

  init: async () => {
    const [settings, appVersion] = await Promise.all([
      mailApi.getSettings(),
      getCurrentAppVersion(),
    ]);
    applyThemeClass(settings.theme);
    const accounts = await mailApi.accountsList(settings.demoMode);
    const folders = await mailApi.foldersList(settings.demoMode, null);

    set({
      initialized: true,
      appVersion,
      settings,
      accounts,
      folders,
      selectedAccountId: null,
      selectedMessageId: accounts.length === 0 ? null : get().selectedMessageId,
      selectedMessageDetail: accounts.length === 0 ? null : get().selectedMessageDetail,
    });

    if (isTauriEnvironment() && !startupUpdateCheckScheduled) {
      startupUpdateCheckScheduled = true;
      window.setTimeout(() => {
        void get().checkForUpdate({ silent: true });
      }, 4000);
    }

    await get().refreshData();
    const firstId = get().messages[0]?.id ?? null;
    if (firstId) {
      await get().selectMessage(firstId);
    }

    await mailApi.subscribeEvents({
      onNewMessages: (payload) => {
        if (get().syncing) {
          manualSyncAddedCount += payload.addedCount;
        }
        void get().refreshData();
      },
      onAuthStatus: (payload) => {
        set((state) => ({
          accounts: state.accounts.map((acc) =>
            acc.id === payload.accountId
              ? {
                  ...acc,
                  syncStatus: payload.syncStatus,
                  statusDetail: payload.detail,
                }
              : acc,
          ),
        }));
      },
      onOutboxResult: (payload) => {
        if (payload.status === 'sent') {
          get().showToast('邮件已投递成功');
          void get().refreshData();
        } else if (payload.status === 'failed') {
          get().showToast(`发信重试中 (${payload.retryCount})：${payload.error ?? '网络异常'}`);
        }
      },
      onAccountsReordered: (orderedIds) => {
        const rank = new Map(orderedIds.map((id, i) => [id, i]));
        set((state) => ({
          accounts: [...state.accounts].sort(
            (a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999),
          ),
        }));
      },
    });
  },

  refreshData: async () => {
    const {
      settings,
      selectedAccountId,
      selectedFolderRole,
      selectedCategory,
      unreadOnly,
      flaggedOnly,
    } = get();

    set({ loadingList: true });
    try {
      const [accounts, folders, page] = await Promise.all([
        mailApi.accountsList(settings.demoMode),
        mailApi.foldersList(settings.demoMode, null),
        mailApi.messagesList(
          {
            accountId: selectedAccountId,
            folderRole: selectedFolderRole,
            category: selectedCategory,
            unreadOnly,
            flaggedOnly,
            limit: 80,
            offset: 0,
          },
          settings.demoMode,
        ),
      ]);

      set({
        accounts,
        folders,
        messages: page.items,
        totalMessages: page.total,
        categoryCounts: page.categoryCounts,
        hasMore: page.hasMore,
        loadingList: false,
      });
    } catch (err) {
      set({ loadingList: false });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  selectScope: async (accountId, folderRole, opts) => {
    set({
      selectedAccountId: accountId,
      selectedFolderRole: folderRole,
      flaggedOnly: opts?.flaggedOnly ?? false,
      searchKeyword: '',
      searchResults: null,
      searchLatencyMs: null,
      selectedMessageId: null,
      selectedMessageDetail: null,
    });
    await get().refreshData();
    const firstId = get().messages[0]?.id ?? null;
    if (firstId) {
      await get().selectMessage(firstId);
    }
  },

  setCategory: async (category) => {
    set({ selectedCategory: category });
    await get().refreshData();
  },

  setUnreadOnly: async (unreadOnly) => {
    set({ unreadOnly });
    await get().refreshData();
  },

  selectMessage: async (id) => {
    const { settings, messages } = get();
    set({ selectedMessageId: id, detailLoading: true });
    try {
      const detail = await mailApi.messageGetDetail(id, settings.demoMode);
      set({ selectedMessageDetail: detail, detailLoading: false });

      const target = messages.find((m) => m.id === id);
      if (target?.isUnread) {
        await mailApi.messageUpdateFlags(id, false, null, settings.demoMode);
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === id ? { ...m, isUnread: false } : m,
          ),
          selectedMessageDetail:
            state.selectedMessageDetail?.id === id
              ? { ...state.selectedMessageDetail, isUnread: false }
              : state.selectedMessageDetail,
        }));
        const [accounts, folders] = await Promise.all([
          mailApi.accountsList(settings.demoMode),
          mailApi.foldersList(settings.demoMode, null),
        ]);
        set({ accounts, folders });
      }
    } catch (err) {
      set({ detailLoading: false });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  toggleMessageUnread: async (id, nextUnread) => {
    const { settings, messages } = get();
    const current = messages.find((m) => m.id === id)?.isUnread ?? false;
    const targetUnread = nextUnread ?? !current;
    await mailApi.messageUpdateFlags(id, targetUnread, null, settings.demoMode);
    await get().refreshData();
    if (get().selectedMessageDetail?.id === id) {
      set((s) => ({
        selectedMessageDetail: s.selectedMessageDetail
          ? { ...s.selectedMessageDetail, isUnread: targetUnread }
          : null,
      }));
    }
  },

  markAllRead: async () => {
    if (get().markingAllRead) return;
    const {
      settings,
      selectedAccountId,
      selectedFolderRole,
      selectedCategory,
      flaggedOnly,
    } = get();
    set({ markingAllRead: true });
    try {
      const count = await mailApi.messagesMarkAllRead(
        {
          accountId: selectedAccountId,
          folderRole: selectedFolderRole,
          category: selectedCategory,
          flaggedOnly,
        },
        settings.demoMode,
      );
      if (count === 0) {
        get().showToast('当前视图没有未读邮件');
        return;
      }

      const detail = get().selectedMessageDetail;
      if (
        detail &&
        detail.isUnread &&
        (!selectedAccountId || detail.accountId === selectedAccountId) &&
        detail.folderRole === selectedFolderRole &&
        (selectedCategory === 'all' || detail.category === selectedCategory) &&
        (!flaggedOnly || detail.isFlagged)
      ) {
        set({
          selectedMessageDetail: { ...detail, isUnread: false },
        });
      }

      await get().refreshData();
      get().showToast(`已将 ${count} 封邮件标为已读`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    } finally {
      set({ markingAllRead: false });
    }
  },

  toggleMessageFlagged: async (id) => {
    const { settings, messages } = get();
    const current = messages.find((m) => m.id === id)?.isFlagged ?? false;
    const nextFlagged = !current;
    await mailApi.messageUpdateFlags(id, null, nextFlagged, settings.demoMode);
    set((state) => ({
      messages: state.messages.map((m) =>
        m.id === id ? { ...m, isFlagged: nextFlagged } : m,
      ),
      selectedMessageDetail:
        state.selectedMessageDetail?.id === id
          ? { ...state.selectedMessageDetail, isFlagged: nextFlagged }
          : state.selectedMessageDetail,
    }));
  },

  moveMessage: async (id, targetFolder) => {
    const { settings } = get();
    await mailApi.messageMove(id, targetFolder, settings.demoMode);
    if (get().selectedMessageId === id) {
      set({ selectedMessageId: null, selectedMessageDetail: null });
    }
    await get().refreshData();
    get().showToast(`已移至${targetFolder === 'trash' ? '废纸篓' : targetFolder === 'archive' ? '归档' : targetFolder}`);
  },

  bulkDeleteMessages: async (ids, permanent = false) => {
    if (get().deletingMessages || ids.length === 0) return 0;
    const { settings, selectedMessageId, searchResults } = get();
    set({ deletingMessages: true });
    try {
      const count = await mailApi.messagesBulkDelete(
        { ids, permanent },
        settings.demoMode,
      );
      const idSet = new Set(ids);
      if (selectedMessageId && idSet.has(selectedMessageId)) {
        set({ selectedMessageId: null, selectedMessageDetail: null });
      }
      if (searchResults !== null) {
        set({
          searchResults: searchResults.filter((m) => !idSet.has(m.id)),
        });
      }
      await get().refreshData();
      if (count > 0) {
        get().showToast(
          permanent
            ? `已彻底删除 ${count} 封邮件`
            : `已将 ${count} 封邮件移至废纸篓`,
        );
      } else {
        get().showToast('没有可删除的邮件');
      }
      return count;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return 0;
    } finally {
      set({ deletingMessages: false });
    }
  },

  emptyTrash: async () => {
    if (get().deletingMessages) return 0;
    const { settings, selectedAccountId, selectedMessageDetail } = get();
    set({ deletingMessages: true });
    try {
      const count = await mailApi.messagesEmptyTrash(
        selectedAccountId,
        settings.demoMode,
      );
      if (
        selectedMessageDetail &&
        selectedMessageDetail.folderRole === 'trash' &&
        (!selectedAccountId || selectedMessageDetail.accountId === selectedAccountId)
      ) {
        set({ selectedMessageId: null, selectedMessageDetail: null });
      }
      await get().refreshData();
      get().showToast(
        count > 0 ? `已清空废纸篓（共 ${count} 封邮件）` : '废纸篓已为空',
      );
      return count;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return 0;
    } finally {
      set({ deletingMessages: false });
    }
  },

  loadMoreMessages: async () => {
    const {
      settings,
      selectedAccountId,
      selectedFolderRole,
      selectedCategory,
      unreadOnly,
      flaggedOnly,
      messages,
      hasMore,
      loadingList,
    } = get();
    if (!hasMore || loadingList) return;
    set({ loadingList: true });
    try {
      const page = await mailApi.messagesList(
        {
          accountId: selectedAccountId,
          folderRole: selectedFolderRole,
          category: selectedCategory,
          unreadOnly,
          flaggedOnly,
          limit: 80,
          offset: messages.length,
        },
        settings.demoMode,
      );
      set({
        messages: [...messages, ...page.items],
        totalMessages: page.total,
        hasMore: page.hasMore,
        loadingList: false,
      });
    } catch {
      set({ loadingList: false });
    }
  },

  runSearch: async (keyword) => {
    const { settings } = get();
    set({ searchKeyword: keyword });
    const trimmed = keyword.trim();
    if (!trimmed) {
      set({ searchResults: null, searchLatencyMs: null });
      return;
    }
    const t0 = performance.now();
    const results = await mailApi.messagesSearch(trimmed, 100, settings.demoMode);
    const dt = Math.round((performance.now() - t0) * 10) / 10;
    set({ searchResults: results, searchLatencyMs: dt });
  },

  clearSearch: () => {
    set({ searchKeyword: '', searchResults: null, searchLatencyMs: null });
  },

  allowRemoteImagesForMessage: (id) => {
    set((state) => ({
      allowRemoteImagesByMsgId: { ...state.allowRemoteImagesByMsgId, [id]: true },
    }));
  },

  revokeRemoteImagesForMessage: (id) => {
    set((state) => {
      if (!(id in state.allowRemoteImagesByMsgId)) return state;
      const next = { ...state.allowRemoteImagesByMsgId };
      delete next[id];
      return { allowRemoteImagesByMsgId: next };
    });
  },

  setPaneWidths: (sidebarWidth, listWidth) => {
    const clampedSidebar = Math.max(180, Math.min(340, Math.round(sidebarWidth)));
    const clampedList = Math.max(260, Math.min(520, Math.round(listWidth)));
    set((state) => ({
      settings: {
        ...state.settings,
        sidebarWidth: clampedSidebar,
        listWidth: clampedList,
      },
    }));
    void mailApi.updateSettings({
      sidebarWidth: clampedSidebar,
      listWidth: clampedList,
    });
  },

  updateSettings: async (patch) => {
    const next = await mailApi.updateSettings(patch);
    applyThemeClass(next.theme);
    set({ settings: next });
  },

  setThemeWithTransition: async (theme) => {
    transitionThemeWithErosion(theme, (t) => {
      applyThemeClass(t);
      set((state) => ({ settings: { ...state.settings, theme: t } }));
    });
    const next = await mailApi.updateSettings({ theme });
    set({ settings: next });
  },

  reorderAccounts: async (orderedIds) => {
    const rank = new Map(orderedIds.map((id, idx) => [id, idx]));
    set((state) => ({
      accounts: [...state.accounts].sort(
        (a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999),
      ),
    }));
    await mailApi.accountsReorder(orderedIds, get().settings.demoMode);
  },

  reorderCategories: async (categoryOrder) => {
    set((state) => ({
      settings: { ...state.settings, categoryOrder },
    }));
    await mailApi.updateSettings({ categoryOrder });
  },

  setDemoMode: async (enabled) => {
    await get().updateSettings({ demoMode: enabled });
    set({
      selectedAccountId: null,
      selectedFolderRole: 'inbox',
      selectedCategory: 'all',
      selectedMessageId: null,
      selectedMessageDetail: null,
    });
    await get().refreshData();
    const firstId = get().messages[0]?.id ?? null;
    if (firstId) {
      await get().selectMessage(firstId);
    }
  },

  syncNow: async (accountId = null) => {
    if (get().syncing) return;
    const { settings } = get();
    const startedAt = Date.now();
    manualSyncAddedCount = 0;
    set({ syncing: true, syncingAccountId: accountId ?? null });
    try {
      await mailApi.accountSyncNow(accountId ?? null, settings.demoMode);
      const isTestEnv = (import.meta as { env?: { MODE?: string } }).env?.MODE === 'test';
      if (!isTestEnv) {
        const remaining = MIN_SYNC_VISUAL_MS - (Date.now() - startedAt);
        if (remaining > 0) {
          await new Promise((resolve) => setTimeout(resolve, remaining));
        }
      }
      await get().refreshData();
      get().showToast(
        manualSyncAddedCount > 0
          ? `同步完成 · 收到 ${manualSyncAddedCount} 封新邮件`
          : '同步完成 · 已是最新',
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    } finally {
      set({ syncing: false, syncingAccountId: null });
    }
  },

  setUpdateProxyUrl: (url) => {
    const trimmed = url.trim();
    try {
      if (trimmed) {
        localStorage.setItem(UPDATE_PROXY_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(UPDATE_PROXY_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
    set({ updateProxyUrl: url });
  },

  checkForUpdate: async (opts) => {
    const silent = Boolean(opts?.silent);
    const currentStatus = get().updateStatus;
    if (currentStatus === 'downloading' || currentStatus === 'installing') {
      return;
    }

    set({
      updateStatus: 'checking',
      updateError: null,
    });

    try {
      if (pendingUpdateRef) {
        await pendingUpdateRef.close().catch(() => {});
        pendingUpdateRef = null;
      }

      const proxy = opts?.proxy !== undefined ? opts.proxy : get().updateProxyUrl;
      const found = await checkForAppUpdate({ proxy });
      if (!found) {
        set({
          updateStatus: 'up_to_date',
          availableUpdate: null,
          updateProgress: { ...EMPTY_PROGRESS },
        });
        if (!silent) {
          get().showToast(`当前已是最新版本 v${get().appVersion}`);
        }
        return;
      }

      pendingUpdateRef = found;
      set({
        updateStatus: 'available',
        availableUpdate: {
          version: found.version,
          currentVersion: found.currentVersion,
          date: found.date,
          body: found.body,
        },
        updateProgress: { ...EMPTY_PROGRESS },
      });
      if (!silent) {
        get().showToast(`发现新版本 v${found.version}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (silent) {
        set({ updateStatus: 'idle', updateError: null });
      } else {
        set({ updateStatus: 'error', updateError: msg });
        get().showToast(`检查更新失败：${msg}`);
      }
    }
  },

  installAvailableUpdate: async () => {
    const target = pendingUpdateRef;
    if (!target) {
      await get().checkForUpdate({ silent: false });
      return;
    }
    set({
      updateStatus: 'downloading',
      updateError: null,
      updateProgress: { downloaded: 0, total: null, percent: 0 },
    });
    try {
      await target.downloadAndInstall((progress) => {
        set({
          updateStatus: progress.percent === 100 ? 'installing' : 'downloading',
          updateProgress: progress,
        });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({
        updateStatus: 'error',
        updateError: msg,
      });
      get().showToast(`安装更新失败：${msg}`);
    }
  },
}));
