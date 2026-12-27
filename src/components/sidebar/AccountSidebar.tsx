import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  FileEdit,
  Flag,
  GripVertical,
  Inbox,
  Loader2,
  Pencil,
  Pipette,
  Plus,
  RefreshCw,
  Send,
  SendHorizontal,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { usePointerReorder } from '../../hooks/usePointerReorder';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type { AccountSummary, FolderRole } from '../../types/mail';
import { parseAccountDiagnosis } from '../../utils/accountDiagnostics';
import { isWindowsRuntime } from '../../utils/sanitizeMailHtml';
import { ACCOUNT_PRESET_COLORS } from '../common/AccountColorPicker';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ACCOUNTS_COLLAPSED_STORAGE_KEY = 'openmail.sidebarAccountsCollapsed.v1';

interface AccountSidebarProps {
  width: number;
  onOpenAddAccount: () => void;
  onOpenSettings?: () => void;
  onSelectAccountSettings: (
    account: AccountSummary,
    opts?: { autoRunTest?: boolean },
  ) => void;
}

const ROLE_ICON: Record<FolderRole, typeof Inbox> = {
  inbox: Inbox,
  sent: Send,
  drafts: FileEdit,
  archive: Archive,
  junk: ShieldAlert,
  trash: Trash2,
  custom: Inbox,
};

const FOLDER_ROLE_ORDER: Record<FolderRole, number> = {
  inbox: 0,
  sent: 1,
  drafts: 2,
  archive: 3,
  junk: 4,
  trash: 5,
  custom: 6,
};

function SyncDot({
  status,
  detail,
}: {
  status: AccountSummary['syncStatus'];
  detail?: string | null;
}) {
  if (status === 'syncing') {
    return (
      <span
        className="w-2 h-2 rounded-full bg-sky-500 animate-pulse shrink-0"
        title={detail ?? '同步中'}
      />
    );
  }
  if (status === 'online') {
    return (
      <span
        className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"
        title={detail ?? 'IMAP IDLE 在线'}
      />
    );
  }
  if (status === 'reconnecting') {
    return (
      <span
        className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0"
        title={detail ?? '网络波动重连中（凭据保留）'}
      />
    );
  }
  if (status === 'offline') {
    return (
      <span
        className="w-2 h-2 rounded-full bg-zinc-400 dark:bg-zinc-500 ring-2 ring-amber-500/75 shrink-0"
        title={detail ?? '离线 · 网络不可达，每 15s 心跳检测自动恢复'}
      />
    );
  }
  if (status === 'auth_error') {
    return (
      <span
        className="w-2 h-2 rounded-full bg-rose-500 shrink-0"
        title={detail ?? '需要重新授权'}
      />
    );
  }
  return (
    <span
      className="w-2 h-2 rounded-full bg-zinc-400 shrink-0"
      title={detail ?? '空闲'}
    />
  );
}

function StatusTag({
  status,
  detail,
}: {
  status: AccountSummary['syncStatus'];
  detail?: string | null;
}) {
  if (status === 'offline') {
    return (
      <span
        title={detail ?? '离线 · 心跳检测自动恢复中'}
        className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300"
      >
        离线
      </span>
    );
  }
  if (status === 'reconnecting') {
    return (
      <span
        title={detail ?? '网络重连中'}
        className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-sky-500/15 text-sky-700 dark:text-sky-300"
      >
        重连
      </span>
    );
  }
  if (status === 'auth_error') {
    return (
      <span
        title={detail ?? '需要重新授权'}
        className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-rose-500/15 text-rose-700 dark:text-rose-300"
      >
        需授权
      </span>
    );
  }
  return null;
}

export function AccountSidebar({
  width,
  onOpenAddAccount,
  onOpenSettings,
  onSelectAccountSettings,
}: AccountSidebarProps) {
  const {
    settings,
    accounts,
    folders,
    selectedAccountId,
    selectedFolderRole,
    activeView,
    flaggedOnly,
    aiDigestHistory,
    aiDigestJob,
    outboxItems,
    selectScope,
    setActiveView,
    reorderAccounts,
    syncNow,
    refreshData,
    updateSettings,
    showToast,
  } = useMailStore();

  const [accountsSectionCollapsed, setAccountsSectionCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ACCOUNTS_COLLAPSED_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});
  const [contextMenu, setContextMenu] = useState<{
    accountId: string;
    x: number;
    y: number;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const quickColorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (quickColorTimerRef.current) {
        clearTimeout(quickColorTimerRef.current);
      }
    };
  }, []);

  const accountIds = useMemo(() => accounts.map((a) => a.id), [accounts]);
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const {
    orderedIds,
    draggingId,
    registerRef,
    handlePointerDown,
    shouldSuppressClick,
  } = usePointerReorder({
    ids: accountIds,
    axis: 'y',
    onCommit: (nextIds) => void reorderAccounts(nextIds),
  });

  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => {
      setContextMenu(null);
      setConfirmDeleteId(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    window.addEventListener('pointerdown', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', closeMenu, true);
    return () => {
      window.removeEventListener('pointerdown', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', closeMenu, true);
    };
  }, [contextMenu]);

  const totalUnread = accounts.reduce((sum, acc) => sum + acc.unreadCount, 0);
  const showWinBrand = isWindowsRuntime() || settings.previewWin11Controls;

  const toggleExpand = (id: string) => {
    setExpandedAccounts((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const navItemClass = (active: boolean) =>
    `w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-[13px] transition cursor-pointer ${
      active
        ? 'bg-[#007aff] text-white font-medium shadow-xs'
        : 'text-zinc-700 dark:text-zinc-200 hover:bg-black/6 dark:hover:bg-white/8'
    }`;

  const contextAccount = contextMenu ? accountMap.get(contextMenu.accountId) ?? null : null;

  const handleCopyEmail = async (email: string) => {
    try {
      await navigator.clipboard?.writeText(email);
      showToast(`已复制邮箱地址：${email}`);
    } catch {
      showToast(email);
    }
  };

  const handleDeleteFromMenu = async (acc: AccountSummary) => {
    if (confirmDeleteId !== acc.id) {
      setConfirmDeleteId(acc.id);
      return;
    }
    try {
      await mailApi.accountDelete(acc.id, settings.demoMode);
      if (settings.defaultSendAccountId === acc.id) {
        await updateSettings({ defaultSendAccountId: null });
      }
      setContextMenu(null);
      setConfirmDeleteId(null);
      await refreshData();
      showToast(`已移除账号 ${acc.email}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const commitQuickColor = async (
    accountId: string,
    cleanHex: string,
    prevHex: string,
    silentToast: boolean,
  ) => {
    try {
      await mailApi.accountUpdateColor(accountId, cleanHex, settings.demoMode);
      if (!silentToast) {
        showToast('已更新标识色（无需重连）');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(msg);
      useMailStore.setState((s) => ({
        accounts: s.accounts.map((a) => (a.id === accountId ? { ...a, colorHex: prevHex } : a)),
      }));
    }
  };

  const persistQuickColor = (
    acc: AccountSummary,
    nextHex: string,
    opts?: { closeAfter?: boolean; debounced?: boolean },
  ) => {
    const trimmed = nextHex.trim();
    if (!HEX_COLOR_RE.test(trimmed)) return;
    const cleanHex = trimmed.toLowerCase();
    const prevHex =
      useMailStore.getState().accounts.find((a) => a.id === acc.id)?.colorHex ?? acc.colorHex;

    useMailStore.setState((s) => ({
      accounts: s.accounts.map((a) => (a.id === acc.id ? { ...a, colorHex: cleanHex } : a)),
    }));

    if (opts?.debounced) {
      if (quickColorTimerRef.current) {
        clearTimeout(quickColorTimerRef.current);
      }
      quickColorTimerRef.current = setTimeout(() => {
        quickColorTimerRef.current = null;
        void commitQuickColor(acc.id, cleanHex, prevHex, true);
      }, 150);
    } else {
      if (quickColorTimerRef.current) {
        clearTimeout(quickColorTimerRef.current);
        quickColorTimerRef.current = null;
      }
      void commitQuickColor(acc.id, cleanHex, prevHex, false);
    }

    if (opts?.closeAfter) {
      setContextMenu(null);
    }
  };

  return (
    <aside
      style={{ width }}
      className="mac-sidebar-glass shrink-0 h-full flex flex-col border-r border-black/8 dark:border-white/10 select-none overflow-hidden"
    >
      {/* Top Drag Safe Area: reserves room for macOS traffic lights cleanly */}
      <div
        data-tauri-drag-region
        className="h-11 shrink-0 px-3.5 flex items-center justify-between"
      >
        {showWinBrand ? (
          <span
            data-tauri-drag-region
            className="text-xs font-semibold tracking-tight text-zinc-700 dark:text-zinc-200"
          >
            openMail
          </span>
        ) : (
          <span data-tauri-drag-region className="w-16 h-full" />
        )}
      </div>

      <div className="flex-1 overflow-y-auto mac-scrollbar px-2.5 pb-3 space-y-5">
        {/* Favorites / Unified */}
        <section>
          <div className="px-2.5 pb-1.5 text-[11px] font-semibold tracking-wider uppercase text-zinc-500 dark:text-zinc-400">
            个人收藏
          </div>
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => void selectScope(null, 'inbox')}
              className={navItemClass(
                activeView === 'mail' &&
                  selectedAccountId === null &&
                  selectedFolderRole === 'inbox' &&
                  !flaggedOnly,
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Inbox className="w-4 h-4 shrink-0" />
                <span className="truncate">所有收件箱</span>
              </span>
              {totalUnread > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[11px] font-medium ${
                    activeView === 'mail' &&
                    selectedAccountId === null &&
                    selectedFolderRole === 'inbox' &&
                    !flaggedOnly
                      ? 'bg-white/25 text-white'
                      : 'bg-black/8 dark:bg-white/12 text-zinc-700 dark:text-zinc-200'
                  }`}
                >
                  {totalUnread}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'inbox', { flaggedOnly: true })}
              className={navItemClass(
                activeView === 'mail' && selectedAccountId === null && flaggedOnly,
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Flag className="w-4 h-4 shrink-0" />
                <span className="truncate">已加星标</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'sent')}
              className={navItemClass(
                activeView === 'mail' &&
                  selectedAccountId === null &&
                  selectedFolderRole === 'sent',
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Send className="w-4 h-4 shrink-0" />
                <span className="truncate">所有已发送</span>
              </span>
            </button>

            {(() => {
              const failedOutbox = outboxItems.filter((item) => item.status === 'failed').length;
              const pendingOutbox = outboxItems.filter(
                (item) => item.status === 'pending' || item.status === 'sending',
              ).length;
              const attentionCount = failedOutbox + pendingOutbox;
              const isOutboxActive = activeView === 'outbox';
              return (
                <button
                  type="button"
                  onClick={() => setActiveView('outbox')}
                  className={navItemClass(isOutboxActive)}
                >
                  <span className="flex items-center gap-2 truncate">
                    <SendHorizontal className="w-4 h-4 shrink-0" />
                    <span className="truncate">发件箱</span>
                  </span>
                  {attentionCount > 0 && (
                    <span
                      data-testid="sidebar-outbox-badge"
                      className={`px-1.5 py-0.2 rounded-full text-[11px] font-medium ${
                        isOutboxActive
                          ? 'bg-white/25 text-white'
                          : failedOutbox > 0
                            ? 'bg-rose-500 text-white'
                            : 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {attentionCount}
                    </span>
                  )}
                </button>
              );
            })()}

            <button
              type="button"
              onClick={() => void selectScope(null, 'drafts')}
              className={navItemClass(
                activeView === 'mail' &&
                  selectedAccountId === null &&
                  selectedFolderRole === 'drafts',
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <FileEdit className="w-4 h-4 shrink-0" />
                <span className="truncate">草稿箱</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'archive')}
              className={navItemClass(
                activeView === 'mail' &&
                  selectedAccountId === null &&
                  selectedFolderRole === 'archive',
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Archive className="w-4 h-4 shrink-0" />
                <span className="truncate">归档</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'trash')}
              className={navItemClass(
                activeView === 'mail' &&
                  selectedAccountId === null &&
                  selectedFolderRole === 'trash',
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Trash2 className="w-4 h-4 shrink-0" />
                <span className="truncate">废纸篓</span>
              </span>
            </button>

            <button
              type="button"
              data-testid="sidebar-ai-digest-tab"
              onClick={() => setActiveView('ai_digest')}
              className={navItemClass(activeView === 'ai_digest')}
            >
              <span className="flex items-center gap-2 truncate">
                {aiDigestJob ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4 shrink-0 text-[#007aff] group-hover:text-current" />
                )}
                <span className="truncate">AI 摘要</span>
              </span>
              {aiDigestJob ? (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium shrink-0 ${
                    activeView === 'ai_digest'
                      ? 'bg-white/25 text-white'
                      : 'bg-[#007aff]/12 text-[#007aff] dark:text-sky-300'
                  }`}
                >
                  生成中
                </span>
              ) : (
                aiDigestHistory.length > 0 && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[11px] font-medium tabular-nums shrink-0 ${
                      activeView === 'ai_digest'
                        ? 'bg-white/25 text-white'
                        : 'bg-black/8 dark:bg-white/12 text-zinc-700 dark:text-zinc-200'
                    }`}
                  >
                    {aiDigestHistory.length}
                  </span>
                )
              )}
            </button>
          </div>
        </section>

        {/* Accounts Section (Supports collapsible header, vertical pointer drag-and-drop reordering & right-click menu) */}
        <section>
          <div className="px-2 pb-1.5 flex items-center justify-between gap-1">
            <button
              type="button"
              aria-expanded={!accountsSectionCollapsed}
              aria-label={accountsSectionCollapsed ? '展开邮箱账号列表' : '收起邮箱账号列表'}
              onClick={() => {
                setAccountsSectionCollapsed((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem(ACCOUNTS_COLLAPSED_STORAGE_KEY, next ? '1' : '0');
                  } catch {
                    // ignore storage errors
                  }
                  return next;
                });
              }}
              className="flex items-center gap-1 px-1 py-0.5 rounded-md hover:bg-black/6 dark:hover:bg-white/8 text-[11px] font-semibold tracking-wider uppercase text-zinc-500 dark:text-zinc-400 transition cursor-pointer min-w-0"
            >
              {accountsSectionCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">邮箱账号 ({accounts.length})</span>
              {accountsSectionCollapsed &&
                accounts.some(
                  (a) => a.syncStatus === 'offline' || a.syncStatus === 'auth_error',
                ) && (
                  <span
                    title="有账号离线或需要重新核对"
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      accounts.some((a) => a.syncStatus === 'auth_error')
                        ? 'bg-rose-500'
                        : 'bg-amber-500'
                    }`}
                  />
                )}
              {accountsSectionCollapsed && totalUnread > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-medium bg-black/8 dark:bg-white/12 text-zinc-700 dark:text-zinc-200 tabular-nums shrink-0">
                  {totalUnread}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={onOpenAddAccount}
              title="添加邮箱账号"
              className="p-1 rounded-md hover:bg-black/8 dark:hover:bg-white/10 text-zinc-500 dark:text-zinc-300 cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {!accountsSectionCollapsed && (
          <div className="space-y-1">
            {accounts.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-zinc-400 dark:text-zinc-500 leading-relaxed">
                暂未绑定账号，点击右上角「+」或右侧引导添加。
              </div>
            ) : (
              orderedIds.map((accId, idx) => {
                const acc = accountMap.get(accId);
                if (!acc) return null;
                const isExpanded = expandedAccounts[acc.id] ?? false;
                const isDragging = draggingId === acc.id;
                const isInboxSelected =
                  selectedAccountId === acc.id &&
                  selectedFolderRole === 'inbox' &&
                  !flaggedOnly;
                const rawAccountFolders = folders.filter((f) => f.accountId === acc.id);
                const folderByRole = new Map<string, (typeof rawAccountFolders)[number]>();
                const customFolders: typeof rawAccountFolders = [];
                for (const folder of rawAccountFolders) {
                  if (folder.role === 'custom') {
                    customFolders.push(folder);
                    continue;
                  }
                  const placeholderId = `${acc.id}:${folder.role}`;
                  const existing = folderByRole.get(folder.role);
                  if (!existing) {
                    folderByRole.set(folder.role, folder);
                    continue;
                  }
                  const existingIsPlaceholder = existing.id === placeholderId;
                  const currentIsPlaceholder = folder.id === placeholderId;
                  const mergedUnread = Math.max(existing.unreadCount, folder.unreadCount);
                  if (existingIsPlaceholder && !currentIsPlaceholder) {
                    folderByRole.set(folder.role, { ...folder, unreadCount: mergedUnread });
                  } else {
                    folderByRole.set(folder.role, { ...existing, unreadCount: mergedUnread });
                  }
                }
                const accountFolders = [...folderByRole.values(), ...customFolders].sort(
                  (a, b) => (FOLDER_ROLE_ORDER[a.role] ?? 99) - (FOLDER_ROLE_ORDER[b.role] ?? 99),
                );
                const hasProblem =
                  acc.syncStatus === 'offline' || acc.syncStatus === 'auth_error';
                const diagnosis = hasProblem ? parseAccountDiagnosis(acc) : null;

                return (
                  <div
                    key={acc.id}
                    ref={registerRef(acc.id)}
                    data-reorder-account={acc.id}
                    className={`space-y-0.5 transition-transform ${
                      isDragging ? 'scale-[1.02] relative z-20' : ''
                    }`}
                  >
                    <div
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
                        const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                        setConfirmDeleteId(null);
                        setContextMenu({
                          accountId: acc.id,
                          x: Math.min(e.clientX, Math.max(12, vw - 236)),
                          y: Math.min(e.clientY, Math.max(12, vh - 320)),
                        });
                      }}
                      onPointerDown={(e) => {
                        if ((e.target as HTMLElement).closest('button[data-no-drag="true"]')) {
                          return;
                        }
                        handlePointerDown(acc.id, e);
                      }}
                      className={`group rounded-lg transition touch-none ${
                        isDragging
                          ? 'bg-white dark:bg-zinc-800 shadow-lg ring-2 ring-[#007aff]/60'
                          : isInboxSelected
                            ? 'bg-[#007aff]/14 dark:bg-[#007aff]/25 text-[#007aff] dark:text-sky-300'
                            : 'hover:bg-black/6 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200'
                      }`}
                    >
                      <div className="flex items-center gap-1 px-1.5 py-1.5">
                        <span
                          title="上下拖拽调整账号与 Alt+1~9 快捷键顺序"
                          className="w-0 overflow-hidden group-hover:w-3.5 opacity-0 group-hover:opacity-80 transition-all cursor-grab active:cursor-grabbing text-zinc-400 shrink-0"
                        >
                          <GripVertical className="w-3 h-3" />
                        </span>

                        <button
                          type="button"
                          data-no-drag="true"
                          onClick={() => toggleExpand(acc.id)}
                          className="p-0.5 rounded hover:bg-black/8 dark:hover:bg-white/10 text-zinc-400 cursor-pointer shrink-0"
                          aria-expanded={isExpanded}
                          aria-label={isExpanded ? '收起文件夹' : '展开文件夹'}
                        >
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => {
                            if (shouldSuppressClick()) return;
                            const nextExpanded = !isExpanded;
                            toggleExpand(acc.id);
                            if (nextExpanded) {
                              void selectScope(acc.id, 'inbox');
                            }
                          }}
                          className="flex-1 min-w-0 flex items-center justify-between text-left cursor-pointer"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: acc.colorHex }}
                            />
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium truncate leading-tight flex items-center gap-1">
                                <span className="truncate">{acc.displayName}</span>
                                {idx < 9 && (
                                  <span className="hidden group-hover:inline text-[9px] font-mono opacity-55">
                                    Alt+{idx + 1}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                                {acc.email}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 ml-1">
                            <StatusTag status={acc.syncStatus} detail={acc.statusDetail} />
                            <SyncDot status={acc.syncStatus} detail={acc.statusDetail} />
                            {acc.unreadCount > 0 && (
                              <span className="px-1.5 py-0.2 rounded-full text-[11px] font-medium bg-black/8 dark:bg-white/12 text-zinc-700 dark:text-zinc-200">
                                {acc.unreadCount}
                              </span>
                            )}
                          </div>
                        </button>

                        <button
                          type="button"
                          data-no-drag="true"
                          onClick={() => onSelectAccountSettings(acc)}
                          title={acc.statusDetail ?? '编辑与核对账号配置'}
                          aria-label={`编辑 ${acc.email} 配置`}
                          className={`p-1 rounded hover:bg-black/8 dark:hover:bg-white/10 transition cursor-pointer shrink-0 ${
                            hasProblem
                              ? 'opacity-100 text-amber-500 dark:text-amber-300'
                              : 'opacity-0 group-hover:opacity-100 text-zinc-400'
                          }`}
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {hasProblem && diagnosis && (
                        <button
                          type="button"
                          data-no-drag="true"
                          onClick={() => onSelectAccountSettings(acc)}
                          title={`${diagnosis.summary}（点击打开核对与编辑）`}
                          className={`w-[calc(100%-12px)] mx-1.5 mb-1.5 px-2 py-1 rounded-md text-left text-[10.5px] flex items-center gap-1.5 transition cursor-pointer ${
                            acc.syncStatus === 'auth_error'
                              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20'
                              : 'bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                          }`}
                        >
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span className="truncate flex-1">
                            {diagnosis.category} · 点击核对
                          </span>
                        </button>
                      )}
                    </div>

                    {isExpanded && (
                      <div className="pl-6 space-y-0.5">
                        {accountFolders.map((folder) => {
                          const Icon = ROLE_ICON[folder.role] ?? Inbox;
                          const active =
                            selectedAccountId === acc.id &&
                            selectedFolderRole === folder.role &&
                            !flaggedOnly;
                          return (
                            <button
                              key={folder.id}
                              type="button"
                              onClick={() => void selectScope(acc.id, folder.role)}
                              className={navItemClass(active)}
                            >
                              <span className="flex items-center gap-2 truncate">
                                <Icon className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">{folder.displayName}</span>
                              </span>
                              {folder.unreadCount > 0 && (
                                <span className="text-[11px] opacity-80">{folder.unreadCount}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          )}
        </section>
      </div>

      {/* Bottom connection summary & settings trigger (bottom-left) */}
      {(() => {
        const onlineCount = accounts.filter(
          (a) => a.syncStatus === 'online' || a.syncStatus === 'syncing',
        ).length;
        const offlineCount = accounts.filter((a) => a.syncStatus === 'offline').length;
        const authErrorCount = accounts.filter((a) => a.syncStatus === 'auth_error').length;
        const remoteSyncEnabled = Boolean(settings.remoteSync?.enabled);
        return (
          <div className="px-2.5 py-2 border-t border-black/6 dark:border-white/8 text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-2">
            {onOpenSettings && (
              <button
                type="button"
                aria-label="系统设置"
                title="系统设置、远程同步与账户管理"
                onClick={onOpenSettings}
                className="p-1.5 rounded-lg hover:bg-black/8 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white transition cursor-pointer shrink-0"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}
            <span className="truncate flex-1 min-w-0">
              在线 {onlineCount}/{accounts.length}
              {offlineCount > 0 ? ` · ${offlineCount} 离线(心跳)` : ''}
              {authErrorCount > 0 ? ` · ${authErrorCount} 需核对` : ''}
            </span>
            <span
              className={`inline-flex items-center gap-1 truncate max-w-[92px] px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0 ${
                remoteSyncEnabled
                  ? 'bg-[#007aff]/12 text-[#007aff] dark:text-sky-300'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
              title={
                remoteSyncEnabled
                  ? `已启用远程目录加密同步：${settings.remoteSync.serverUrl}`
                  : '未配置远程同步，数据默认加密保存在本地 SQLCipher 与系统钥匙串'
              }
            >
              {remoteSyncEnabled && <Cloud className="w-3 h-3 shrink-0" />}
              <span className="truncate">
                {remoteSyncEnabled ? '远程同步' : '本地已加密'}
              </span>
            </span>
          </div>
        );
      })()}

      {/* Account right-click context menu */}
      {contextMenu && contextAccount && (
        <div
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-50 w-56 py-1.5 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-black/10 dark:border-white/12 shadow-2xl text-xs text-zinc-800 dark:text-zinc-100"
        >
          <div className="px-3 py-1 border-b border-black/6 dark:border-white/8">
            <div className="font-medium truncate">{contextAccount.displayName}</div>
            <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate">
              {contextAccount.email}
            </div>
          </div>

          {(() => {
            const currentHex = HEX_COLOR_RE.test(contextAccount.colorHex.trim())
              ? contextAccount.colorHex.trim().toLowerCase()
              : '#007aff';
            const isCustom = !ACCOUNT_PRESET_COLORS.some(
              (c) => c.toLowerCase() === currentHex,
            );
            return (
              <div className="px-3 py-2 border-b border-black/6 dark:border-white/8 mb-1 space-y-1.5">
                <div className="flex items-center justify-between text-[10.5px] text-zinc-500 dark:text-zinc-400">
                  <span>快捷标识色</span>
                  <span className="font-mono uppercase">{currentHex}</span>
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  {ACCOUNT_PRESET_COLORS.map((c) => {
                    const selected = c.toLowerCase() === currentHex;
                    return (
                      <button
                        key={c}
                        type="button"
                        aria-label={`快捷选择颜色 ${c}`}
                        title={c}
                        onClick={() =>
                          persistQuickColor(contextAccount, c, { closeAfter: true })
                        }
                        style={{ backgroundColor: c }}
                        className={`w-4 h-4 rounded-full flex items-center justify-center transition cursor-pointer shrink-0 ${
                          selected
                            ? 'ring-2 ring-offset-1 ring-[#007aff] dark:ring-offset-zinc-900 scale-110'
                            : 'opacity-85 hover:opacity-100 hover:scale-110'
                        }`}
                      >
                        {selected && <Check className="w-2.5 h-2.5 text-white drop-shadow-2xs" />}
                      </button>
                    );
                  })}
                  <label
                    title="自定义颜色盘"
                    onClick={(e) => e.stopPropagation()}
                    className={`relative w-4 h-4 rounded-full cursor-pointer shrink-0 flex items-center justify-center transition ${
                      isCustom
                        ? 'ring-2 ring-offset-1 ring-[#007aff] dark:ring-offset-zinc-900 scale-110'
                        : 'hover:scale-110'
                    }`}
                    style={{
                      background: isCustom
                        ? currentHex
                        : 'conic-gradient(from 0deg, #ff3b30, #ff9500, #ffcc00, #34c759, #00c7be, #007aff, #af52de, #ff2d55, #ff3b30)',
                    }}
                  >
                    {isCustom ? (
                      <Pipette className="w-2.5 h-2.5 text-white drop-shadow-2xs pointer-events-none" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-white dark:bg-zinc-900 pointer-events-none" />
                    )}
                    <input
                      type="color"
                      aria-label="快捷自定义颜色盘"
                      value={currentHex}
                      onChange={(e) =>
                        persistQuickColor(contextAccount, e.target.value, {
                          debounced: true,
                          closeAfter: false,
                        })
                      }
                      onBlur={(e) =>
                        persistQuickColor(contextAccount, e.target.value, {
                          debounced: false,
                          closeAfter: false,
                        })
                      }
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </label>
                </div>
              </div>
            );
          })()}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSelectAccountSettings(contextAccount);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white transition text-left cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            <span>编辑与核对账号配置</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSelectAccountSettings(contextAccount, { autoRunTest: true });
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white transition text-left cursor-pointer"
          >
            <Activity className="w-3.5 h-3.5" />
            <span>一键连通性体检</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void syncNow(contextAccount.id);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white transition text-left cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>立即重连并同步</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              void handleCopyEmail(contextAccount.email);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white transition text-left cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>复制邮箱地址</span>
          </button>

          <div className="my-1 border-t border-black/6 dark:border-white/8" />

          <button
            type="button"
            role="menuitem"
            onClick={() => void handleDeleteFromMenu(contextAccount)}
            className="w-full px-3 py-1.5 flex items-center gap-2 text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition text-left cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>
              {confirmDeleteId === contextAccount.id ? '再次点击确认移除' : '移除账号'}
            </span>
          </button>
        </div>
      )}
    </aside>
  );
}
