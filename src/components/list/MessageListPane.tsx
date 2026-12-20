import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  Filter,
  Paperclip,
  RefreshCw,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Tag,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { usePointerReorder } from '../../hooks/usePointerReorder';
import { useMailStore } from '../../stores/useMailStore';
import type { AccountSummary, FolderRole, MessageCategory } from '../../types/mail';
import { parseAccountDiagnosis } from '../../utils/accountDiagnostics';

interface MessageListPaneProps {
  width: number;
  onOpenAccountSettings?: (
    account: AccountSummary,
    opts?: { autoRunTest?: boolean },
  ) => void;
  onOpenAiDigest?: () => void;
}

const FOLDER_TITLES: Record<FolderRole, string> = {
  inbox: '收件箱',
  sent: '已发送',
  drafts: '草稿箱',
  archive: '归档',
  junk: '垃圾邮件',
  trash: '废纸篓',
  custom: '自定义文件夹',
};

const CATEGORY_META: Record<
  MessageCategory,
  {
    label: string;
    icon: typeof Sparkles;
    activeClass: string;
  }
> = {
  primary: {
    label: '主要',
    icon: UserCheck,
    activeClass: 'bg-[#007aff] text-white',
  },
  transactions: {
    label: '交易',
    icon: ShoppingBag,
    activeClass: 'bg-emerald-600 text-white',
  },
  updates: {
    label: '更新',
    icon: Bell,
    activeClass: 'bg-indigo-600 text-white',
  },
  promotions: {
    label: '推广',
    icon: Tag,
    activeClass: 'bg-amber-500 text-white',
  },
};

function formatRelativeTime(unixSec: number): string {
  const date = new Date(unixSec * 1000);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }
  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
  if (diffDays === 1) return '昨天';
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function MessageListPane({
  width,
  onOpenAccountSettings,
  onOpenAiDigest,
}: MessageListPaneProps) {
  const {
    settings,
    accounts,
    folders,
    selectedAccountId,
    selectedFolderRole,
    selectedCategory,
    unreadOnly,
    flaggedOnly,
    messages,
    totalMessages,
    categoryCounts,
    searchResults,
    searchKeyword,
    selectedMessageId,
    loadingList,
    syncing,
    syncingAccountId,
    markingAllRead,
    deletingMessages,
    hasMore,
    setCategory,
    setUnreadOnly,
    selectMessage,
    markAllRead,
    bulkDeleteMessages,
    emptyTrash,
    loadMoreMessages,
    reorderCategories,
    syncNow,
  } = useMailStore();

  const parentRef = useRef<HTMLDivElement>(null);
  const lastClickedIdxRef = useRef<number | null>(null);
  const [showRawError, setShowRawError] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmPermanent, setConfirmPermanent] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);

  useEffect(() => {
    setSelectedIds(new Set());
    lastClickedIdxRef.current = null;
    setConfirmPermanent(false);
    setConfirmEmptyTrash(false);
  }, [
    selectedAccountId,
    selectedFolderRole,
    selectedCategory,
    unreadOnly,
    flaggedOnly,
    searchKeyword,
  ]);

  const categoryOrder = useMemo(
    () =>
      settings.categoryOrder?.length === 4
        ? settings.categoryOrder
        : (['primary', 'transactions', 'updates', 'promotions'] as MessageCategory[]),
    [settings.categoryOrder],
  );

  const {
    orderedIds: orderedCategories,
    draggingId: draggingCategoryId,
    registerRef: registerCategoryRef,
    handlePointerDown: handleCategoryPointerDown,
    shouldSuppressClick: shouldSuppressCategoryClick,
  } = usePointerReorder({
    ids: categoryOrder,
    axis: 'x',
    onCommit: (nextIds) => void reorderCategories(nextIds as MessageCategory[]),
  });

  const displayMessages = searchResults !== null ? searchResults : messages;
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const rowVirtualizer = useVirtualizer({
    count: displayMessages.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 94,
    overscan: 8,
  });

  const currentAccount = selectedAccountId ? accountMap.get(selectedAccountId) : null;
  const syncingScopeText = syncingAccountId
    ? (accountMap.get(syncingAccountId)?.email ?? '当前账号')
    : accounts.length > 0
      ? `全部 ${accounts.length} 个账号`
      : '正在同步收件箱';
  const headerTitle =
    searchResults !== null
      ? `搜索 “${searchKeyword}”`
      : flaggedOnly
        ? '已加星标'
        : currentAccount
          ? `${currentAccount.displayName} · ${FOLDER_TITLES[selectedFolderRole]}`
          : `所有${FOLDER_TITLES[selectedFolderRole]}`;

  const handleScroll = () => {
    const el = parentRef.current;
    if (!el || !hasMore || searchResults !== null) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
      void loadMoreMessages();
    }
  };

  const totalCountAllCategories = Object.values(categoryCounts).reduce((a, b) => a + b, 0);
  const isTrashView = searchResults === null && selectedFolderRole === 'trash';
  const selectedCount = selectedIds.size;
  const allVisibleSelected =
    displayMessages.length > 0 &&
    displayMessages.every((m) => selectedIds.has(m.id));

  const toggleSelectionMode = () => {
    setConfirmEmptyTrash(false);
    setSelectionMode((prev) => {
      const next = !prev;
      if (!next) {
        setSelectedIds(new Set());
        lastClickedIdxRef.current = null;
        setConfirmPermanent(false);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setConfirmPermanent(false);
    if (allVisibleSelected) {
      setSelectedIds(new Set());
      lastClickedIdxRef.current = null;
      return;
    }
    setSelectedIds(new Set(displayMessages.map((m) => m.id)));
  };

  const handleToggleRowSelection = (index: number, id: string, shiftKey: boolean) => {
    setConfirmPermanent(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, index);
        const end = Math.max(lastClickedIdxRef.current, index);
        for (let i = start; i <= end; i += 1) {
          const item = displayMessages[i];
          if (item) next.add(item.id);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    lastClickedIdxRef.current = index;
  };

  const handleBulkDelete = async (permanent: boolean) => {
    if (selectedCount === 0 || deletingMessages) return;
    const count = await bulkDeleteMessages(Array.from(selectedIds), permanent);
    if (count > 0) {
      setSelectedIds(new Set());
      lastClickedIdxRef.current = null;
      setConfirmPermanent(false);
      setSelectionMode(false);
    }
  };

  const hasUnreadInCurrentScope = useMemo(() => {
    if (searchResults !== null) return false;
    if (unreadOnly) return totalMessages > 0;
    if (messages.some((m) => m.isUnread)) return true;
    if (!hasMore) return false;
    if (!flaggedOnly && selectedCategory === 'all') {
      const matchingFolders = folders.filter(
        (f) =>
          (!selectedAccountId || f.accountId === selectedAccountId) &&
          f.role === selectedFolderRole,
      );
      if (matchingFolders.length > 0) {
        return matchingFolders.some((f) => f.unreadCount > 0);
      }
    }
    return totalMessages > 0;
  }, [
    searchResults,
    unreadOnly,
    totalMessages,
    messages,
    hasMore,
    flaggedOnly,
    selectedCategory,
    folders,
    selectedAccountId,
    selectedFolderRole,
  ]);

  return (
    <section
      style={{ width }}
      className="shrink-0 h-full flex flex-col bg-white/95 dark:bg-zinc-900/95 border-r border-black/8 dark:border-white/10 overflow-hidden"
    >
      {/* List Header */}
      <div className="px-3.5 pt-3 pb-2 border-b border-black/6 dark:border-white/8 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {headerTitle}
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {searchResults !== null
                ? `命中 ${searchResults.length} 封邮件`
                : `共 ${totalMessages} 封邮件`}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenAiDigest && (
              <button
                type="button"
                onClick={onOpenAiDigest}
                title="AI 摘要与分类整理"
                className="flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-[#007aff]/30 bg-[#007aff]/8 text-[#007aff] dark:text-sky-300 hover:bg-[#007aff]/15 transition cursor-pointer"
              >
                <Sparkles className="w-3 h-3" />
                <span>AI 摘要</span>
              </button>
            )}
            <button
              type="button"
              onClick={toggleSelectionMode}
              title={selectionMode ? '退出多选模式' : '批量选择邮件'}
              className={`flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                selectionMode
                  ? 'bg-[#007aff]/12 border-[#007aff]/35 text-[#007aff] dark:text-sky-300'
                  : 'border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/8'
              }`}
            >
              <CheckSquare className="w-3 h-3" />
              <span>{selectionMode ? '取消多选' : '多选'}</span>
            </button>
            {searchResults === null && (
              <button
                type="button"
                disabled={!hasUnreadInCurrentScope || markingAllRead}
                onClick={() => void markAllRead()}
                title="将当前视图内全部未读邮件标为已读"
                className="flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/8 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent"
              >
                <CheckCheck className="w-3 h-3" />
                <span>全部已读</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void setUnreadOnly(!unreadOnly)}
              className={`flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                unreadOnly
                  ? 'bg-[#007aff]/12 border-[#007aff]/35 text-[#007aff] dark:text-sky-300'
                  : 'border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/8'
              }`}
            >
              <Filter className="w-3 h-3" />
              <span>未读</span>
            </button>
          </div>
        </div>

        {selectionMode && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-black/4 dark:bg-white/6 border border-black/8 dark:border-white/10 text-[11px]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={displayMessages.length === 0}
                onClick={toggleSelectAllVisible}
                className="inline-flex items-center gap-1 text-zinc-700 dark:text-zinc-200 hover:text-[#007aff] dark:hover:text-sky-300 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {allVisibleSelected ? (
                  <CheckSquare className="w-3.5 h-3.5 text-[#007aff]" />
                ) : (
                  <Square className="w-3.5 h-3.5 text-zinc-400" />
                )}
                <span>{allVisibleSelected ? '取消全选' : '全选'}</span>
              </button>
              <span className="text-zinc-500 dark:text-zinc-400 tabular-nums">
                已选 {selectedCount} 封
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {isTrashView ? (
                confirmPermanent ? (
                  <>
                    <button
                      type="button"
                      disabled={selectedCount === 0 || deletingMessages}
                      onClick={() => void handleBulkDelete(true)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>确认彻底删除</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingMessages}
                      onClick={() => setConfirmPermanent(false)}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border border-black/10 dark:border-white/15 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      <span>取消</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={selectedCount === 0 || deletingMessages}
                    onClick={() => setConfirmPermanent(true)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>彻底删除</span>
                  </button>
                )
              ) : (
                <button
                  type="button"
                  disabled={selectedCount === 0 || deletingMessages}
                  onClick={() => void handleBulkDelete(false)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>移至废纸篓</span>
                </button>
              )}
            </div>
          </div>
        )}

        {isTrashView && !selectionMode && totalMessages > 0 && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-rose-500/8 dark:bg-rose-500/12 border border-rose-500/20 text-[11px]">
            <span className="text-zinc-600 dark:text-zinc-300 truncate">
              {currentAccount
                ? `清空 ${currentAccount.displayName} 废纸篓`
                : '清空所有账号废纸篓'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              {confirmEmptyTrash ? (
                <>
                  <button
                    type="button"
                    disabled={deletingMessages}
                    onClick={() => {
                      void emptyTrash().then(() => setConfirmEmptyTrash(false));
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>确认清空</span>
                  </button>
                  <button
                    type="button"
                    disabled={deletingMessages}
                    onClick={() => setConfirmEmptyTrash(false)}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border border-black/10 dark:border-white/15 text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                    <span>取消</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={deletingMessages}
                  onClick={() => setConfirmEmptyTrash(true)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空废纸篓</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* macOS Sequoia Mail Capsule Categories (4 category pills support horizontal drag-to-reorder) */}
        {searchResults === null && (
          <div
            className="flex flex-wrap items-center gap-1"
            title="可横向拖拽分类胶囊调整显示顺序"
          >
            <button
              type="button"
              onClick={() => void setCategory('all')}
              className={`shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer ${
                selectedCategory === 'all'
                  ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                  : 'bg-black/5 dark:bg-white/8 text-zinc-600 dark:text-zinc-300 hover:bg-black/10 dark:hover:bg-white/12'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>全部</span>
              {totalCountAllCategories > 0 && (
                <span
                  className={`text-[10px] ${
                    selectedCategory === 'all' ? 'opacity-85' : 'text-zinc-400'
                  }`}
                >
                  {totalCountAllCategories}
                </span>
              )}
            </button>

            {orderedCategories.map((catId) => {
              const cat = catId as MessageCategory;
              const meta = CATEGORY_META[cat];
              if (!meta) return null;
              const Icon = meta.icon;
              const active = selectedCategory === cat;
              const dragging = draggingCategoryId === cat;
              const count = categoryCounts[cat] ?? 0;

              return (
                <button
                  key={cat}
                  ref={registerCategoryRef(cat)}
                  type="button"
                  data-reorder-category={cat}
                  onPointerDown={(e) => handleCategoryPointerDown(cat, e)}
                  onClick={() => {
                    if (shouldSuppressCategoryClick()) return;
                    void setCategory(cat);
                  }}
                  className={`shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium transition touch-none cursor-grab active:cursor-grabbing ${
                    dragging
                      ? 'scale-105 shadow-md ring-2 ring-[#007aff]/60 z-20'
                      : ''
                  } ${
                    active
                      ? meta.activeClass
                      : 'bg-black/5 dark:bg-white/8 text-zinc-600 dark:text-zinc-300 hover:bg-black/10 dark:hover:bg-white/12'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{meta.label}</span>
                  {count > 0 && (
                    <span className={`text-[10px] ${active ? 'opacity-85' : 'text-zinc-400'}`}>
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Offline / Auth Error Diagnosis Banner for currently selected account */}
      {searchResults === null &&
        currentAccount &&
        (currentAccount.syncStatus === 'offline' ||
          currentAccount.syncStatus === 'auth_error' ||
          currentAccount.syncStatus === 'reconnecting') &&
        (() => {
          const diag = parseAccountDiagnosis(currentAccount);
          if (!diag) return null;
          const isAuth = diag.severity === 'auth';
          return (
            <div
              className={`px-3 py-2.5 border-b text-[11px] space-y-1.5 ${
                isAuth
                  ? 'bg-rose-500/10 border-rose-500/20 text-rose-800 dark:text-rose-200'
                  : 'bg-amber-500/10 border-amber-500/20 text-amber-800 dark:text-amber-200'
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="font-semibold flex items-center gap-1.5">
                    <span>{diag.category}</span>
                  </div>
                  <p className="opacity-90 leading-relaxed">{diag.summary}</p>
                  <div className="text-[10.5px] opacity-75 truncate">
                    IMAP {currentAccount.imapHost}:{currentAccount.imapPort} · SMTP{' '}
                    {currentAccount.smtpHost}:{currentAccount.smtpPort} ·{' '}
                    {currentAccount.proxyUrl ? `代理 ${currentAccount.proxyUrl}` : '直连'}
                  </div>
                </div>
              </div>

              {diag.rawError && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowRawError((v) => !v)}
                    className="inline-flex items-center gap-0.5 text-[10.5px] opacity-80 hover:opacity-100 underline cursor-pointer"
                  >
                    <span>{showRawError ? '收起原始错误' : '查看原始错误'}</span>
                    <ChevronDown
                      className={`w-3 h-3 transition-transform ${showRawError ? 'rotate-180' : ''}`}
                    />
                  </button>
                  {showRawError && (
                    <pre className="mt-1 p-1.5 rounded bg-black/5 dark:bg-black/30 text-[10px] font-mono whitespace-pre-wrap break-all select-text">
                      {diag.rawError}
                    </pre>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {onOpenAccountSettings && (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenAccountSettings(currentAccount)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 dark:bg-zinc-900/70 border border-black/10 dark:border-white/12 hover:bg-white dark:hover:bg-zinc-900 font-medium cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      <span>编辑核对</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenAccountSettings(currentAccount, { autoRunTest: true })
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 dark:bg-zinc-900/70 border border-black/10 dark:border-white/12 hover:bg-white dark:hover:bg-zinc-900 font-medium cursor-pointer"
                    >
                      <Activity className="w-3 h-3" />
                      <span>连通性体检</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void syncNow(currentAccount.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 dark:bg-zinc-900/70 border border-black/10 dark:border-white/12 hover:bg-white dark:hover:bg-zinc-900 font-medium cursor-pointer disabled:opacity-50 disabled:cursor-wait"
                >
                  <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin text-[#007aff]' : ''}`} />
                  <span>立即重试</span>
                </button>
              </div>
            </div>
          );
        })()}

      {/* Virtualized Message List */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        {syncing && (
          <div
            role="status"
            aria-live="polite"
            aria-label="正在刷新邮件"
            data-testid="message-list-sync-overlay"
            className="absolute inset-0 z-20 flex items-center justify-center bg-white/60 dark:bg-zinc-950/60 backdrop-blur-[2px] animate-[openmail-fade-in_150ms_ease-out]"
          >
            <div className="mx-4 px-4 py-3 rounded-2xl bg-white/95 dark:bg-zinc-900/95 border border-black/10 dark:border-white/12 shadow-lg flex flex-col items-center gap-2 max-w-[240px]">
              <div className="w-8 h-8 rounded-full bg-[#007aff]/10 dark:bg-sky-400/15 flex items-center justify-center">
                <RefreshCw className="w-4 h-4 animate-spin text-[#007aff] dark:text-sky-400" />
              </div>
              <div className="text-center space-y-0.5 min-w-0 max-w-full">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  正在刷新邮件...
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[200px]">
                  {syncingScopeText}
                </div>
              </div>
            </div>
          </div>
        )}
        <div
          ref={parentRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto mac-scrollbar relative"
        >
        {displayMessages.length === 0 && !loadingList ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-zinc-400 dark:text-zinc-500">
            <p className="text-sm font-medium">当前视图暂无邮件</p>
            <p className="text-xs mt-1">可切换分类胶囊、账号或取消「未读」筛选</p>
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const msg = displayMessages[virtualRow.index];
              const acc = accountMap.get(msg.accountId);
              const selected = selectedMessageId === msg.id;
              const checked = selectedIds.has(msg.id);

              return (
                <div
                  key={msg.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className="px-2 py-1"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      if (selectionMode) {
                        handleToggleRowSelection(virtualRow.index, msg.id, e.shiftKey);
                        return;
                      }
                      void selectMessage(msg.id);
                    }}
                    className={`w-full h-full text-left px-2.5 py-2 rounded-xl transition flex flex-col justify-between cursor-pointer border ${
                      selectionMode && checked
                        ? 'bg-[#007aff]/10 dark:bg-[#007aff]/20 border-[#007aff]/40 text-zinc-900 dark:text-zinc-100'
                        : selected && !selectionMode
                          ? 'bg-[#007aff] text-white border-transparent shadow-sm'
                          : msg.isUnread
                            ? 'bg-[#007aff]/[0.06] dark:bg-[#007aff]/[0.12] hover:bg-[#007aff]/[0.10] dark:hover:bg-[#007aff]/[0.18] border-transparent border-l-[3px] border-l-[#007aff] text-zinc-950 dark:text-white'
                            : 'bg-transparent hover:bg-black/4 dark:hover:bg-white/6 border-transparent border-b-black/5 dark:border-b-white/5 text-zinc-700 dark:text-zinc-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {selectionMode &&
                          (checked ? (
                            <CheckSquare className="w-3.5 h-3.5 text-[#007aff] shrink-0" />
                          ) : (
                            <Square className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          ))}
                        {acc && (
                          <span
                            className="w-1.5 h-3.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                selected && !selectionMode ? '#ffffff' : acc.colorHex,
                            }}
                            title={`账号：${acc.email}`}
                          />
                        )}
                        <span
                          className={`text-[13px] truncate ${
                            selected && !selectionMode
                              ? msg.isUnread
                                ? 'font-bold text-white'
                                : 'font-medium text-white'
                              : msg.isUnread
                                ? 'font-bold text-zinc-950 dark:text-white'
                                : 'font-medium text-zinc-600 dark:text-zinc-400'
                          }`}
                        >
                          {msg.senderName || msg.senderEmail}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {msg.isUnread && (
                          <span
                            className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold leading-tight shrink-0 ${
                              selected && !selectionMode
                                ? 'bg-white/25 text-white'
                                : 'bg-[#007aff]/15 text-[#007aff] dark:bg-sky-400/20 dark:text-sky-300'
                            }`}
                          >
                            未读
                          </span>
                        )}
                        {msg.hasAttachments && (
                          <Paperclip
                            className={`w-3 h-3 ${
                              selected && !selectionMode ? 'text-white/80' : 'text-zinc-400'
                            }`}
                          />
                        )}
                        {msg.isFlagged && (
                          <Star
                            className={`w-3 h-3 fill-current ${
                              selected && !selectionMode
                                ? 'text-amber-200'
                                : 'text-orange-500'
                            }`}
                          />
                        )}
                        <span
                          className={`text-[11px] tabular-nums ${
                            selected && !selectionMode
                              ? 'text-white/85'
                              : msg.isUnread
                                ? 'font-semibold text-[#007aff] dark:text-sky-400'
                                : 'text-zinc-400 dark:text-zinc-500'
                          }`}
                        >
                          {formatRelativeTime(msg.receivedAt)}
                        </span>
                      </div>
                    </div>

                    <div
                      className={`text-[12.5px] truncate pl-3 ${
                        msg.isUnread ? 'font-semibold' : 'font-normal'
                      } ${
                        selected && !selectionMode
                          ? 'text-white'
                          : msg.isUnread
                            ? 'text-zinc-900 dark:text-zinc-100'
                            : 'text-zinc-600 dark:text-zinc-400'
                      }`}
                    >
                      {msg.subject}
                    </div>

                    <div
                      className={`text-[11.5px] truncate pl-3 ${
                        selected && !selectionMode
                          ? 'text-white/80'
                          : 'text-zinc-500 dark:text-zinc-400'
                      }`}
                    >
                      {msg.snippet}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>
    </section>
  );
}
