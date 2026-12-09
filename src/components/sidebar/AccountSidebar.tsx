import { useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FileEdit,
  Flag,
  GripVertical,
  Inbox,
  MailCheck,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { usePointerReorder } from '../../hooks/usePointerReorder';
import { useMailStore } from '../../stores/useMailStore';
import type { AccountSummary, FolderRole } from '../../types/mail';
import { isWindowsRuntime } from '../../utils/sanitizeMailHtml';

interface AccountSidebarProps {
  width: number;
  onOpenAddAccount: () => void;
  onSelectAccountSettings: (account: AccountSummary) => void;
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
  onSelectAccountSettings,
}: AccountSidebarProps) {
  const {
    settings,
    accounts,
    folders,
    selectedAccountId,
    selectedFolderRole,
    flaggedOnly,
    selectScope,
    reorderAccounts,
  } = useMailStore();

  const [expandedAccounts, setExpandedAccounts] = useState<Record<string, boolean>>({});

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
                selectedAccountId === null && selectedFolderRole === 'inbox' && !flaggedOnly,
              )}
            >
              <span className="flex items-center gap-2 truncate">
                <Inbox className="w-4 h-4 shrink-0" />
                <span className="truncate">所有收件箱</span>
              </span>
              {totalUnread > 0 && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[11px] font-medium ${
                    selectedAccountId === null && selectedFolderRole === 'inbox' && !flaggedOnly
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
              className={navItemClass(selectedAccountId === null && flaggedOnly)}
            >
              <span className="flex items-center gap-2 truncate">
                <Flag className="w-4 h-4 shrink-0" />
                <span className="truncate">已加星标</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'sent')}
              className={navItemClass(selectedAccountId === null && selectedFolderRole === 'sent')}
            >
              <span className="flex items-center gap-2 truncate">
                <Send className="w-4 h-4 shrink-0" />
                <span className="truncate">所有已发送</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => void selectScope(null, 'drafts')}
              className={navItemClass(selectedAccountId === null && selectedFolderRole === 'drafts')}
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
                selectedAccountId === null && selectedFolderRole === 'archive',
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
              className={navItemClass(selectedAccountId === null && selectedFolderRole === 'trash')}
            >
              <span className="flex items-center gap-2 truncate">
                <Trash2 className="w-4 h-4 shrink-0" />
                <span className="truncate">废纸篓</span>
              </span>
            </button>
          </div>
        </section>

        {/* Accounts Section (Supports vertical pointer drag-and-drop reordering) */}
        <section>
          <div className="px-2.5 pb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold tracking-wider uppercase text-zinc-500 dark:text-zinc-400">
              邮箱账号 ({accounts.length})
            </span>
            <button
              type="button"
              onClick={onOpenAddAccount}
              title="添加邮箱账号"
              className="p-1 rounded-md hover:bg-black/8 dark:hover:bg-white/10 text-zinc-500 dark:text-zinc-300 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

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
                const accountFolders = folders.filter((f) => f.accountId === acc.id);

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
                      onPointerDown={(e) => {
                        if ((e.target as HTMLElement).closest('button[data-no-drag="true"]')) {
                          return;
                        }
                        handlePointerDown(acc.id, e);
                      }}
                      className={`group flex items-center gap-1 px-1.5 py-1.5 rounded-lg transition touch-none ${
                        isDragging
                          ? 'bg-white dark:bg-zinc-800 shadow-lg ring-2 ring-[#007aff]/60'
                          : isInboxSelected
                            ? 'bg-[#007aff]/14 dark:bg-[#007aff]/25 text-[#007aff] dark:text-sky-300'
                            : 'hover:bg-black/6 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200'
                      }`}
                    >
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
                        aria-label="展开文件夹"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (shouldSuppressClick()) return;
                          void selectScope(acc.id, 'inbox');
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
                        title={acc.statusDetail ?? '账号配置与代理'}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/8 dark:hover:bg-white/10 text-zinc-400 transition cursor-pointer shrink-0"
                      >
                        <MailCheck className="w-3.5 h-3.5" />
                      </button>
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
        </section>
      </div>

      {/* Bottom connection summary */}
      {(() => {
        const onlineCount = accounts.filter(
          (a) => a.syncStatus === 'online' || a.syncStatus === 'syncing',
        ).length;
        const offlineCount = accounts.filter((a) => a.syncStatus === 'offline').length;
        return (
          <div className="px-3 py-2 border-t border-black/6 dark:border-white/8 text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center justify-between gap-2">
            <span className="truncate">
              在线 {onlineCount}/{accounts.length}
              {offlineCount > 0 ? ` · ${offlineCount} 离线(心跳)` : ''}
            </span>
            <span className="truncate max-w-[110px]">本地密钥库已加密</span>
          </div>
        );
      })()}
    </aside>
  );
}
