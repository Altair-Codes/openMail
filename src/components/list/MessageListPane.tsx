import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Bell,
  Filter,
  Paperclip,
  ShoppingBag,
  Sparkles,
  Star,
  Tag,
  UserCheck,
} from 'lucide-react';
import { useMailStore } from '../../stores/useMailStore';
import type { CategoryFilter, FolderRole } from '../../types/mail';

interface MessageListPaneProps {
  width: number;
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

const CATEGORY_PILLS: Array<{
  id: CategoryFilter;
  label: string;
  icon: typeof Sparkles;
  activeClass: string;
}> = [
  {
    id: 'all',
    label: '全部',
    icon: Sparkles,
    activeClass: 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900',
  },
  {
    id: 'primary',
    label: '主要',
    icon: UserCheck,
    activeClass: 'bg-[#007aff] text-white',
  },
  {
    id: 'transactions',
    label: '交易',
    icon: ShoppingBag,
    activeClass: 'bg-emerald-600 text-white',
  },
  {
    id: 'updates',
    label: '更新',
    icon: Bell,
    activeClass: 'bg-indigo-600 text-white',
  },
  {
    id: 'promotions',
    label: '推广',
    icon: Tag,
    activeClass: 'bg-amber-500 text-white',
  },
];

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

export function MessageListPane({ width }: MessageListPaneProps) {
  const {
    accounts,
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
    hasMore,
    setCategory,
    setUnreadOnly,
    selectMessage,
    loadMoreMessages,
  } = useMailStore();

  const parentRef = useRef<HTMLDivElement>(null);

  const displayMessages = searchResults !== null ? searchResults : messages;
  const accountMap = new Map(accounts.map((a) => [a.id, a]));

  const rowVirtualizer = useVirtualizer({
    count: displayMessages.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 94,
    overscan: 8,
  });

  const currentAccount = selectedAccountId ? accountMap.get(selectedAccountId) : null;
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

        {/* macOS Sequoia Mail Capsule Categories */}
        {searchResults === null && (
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5 no-scrollbar">
            {CATEGORY_PILLS.map((pill) => {
              const Icon = pill.icon;
              const active = selectedCategory === pill.id;
              const count =
                pill.id === 'all'
                  ? Object.values(categoryCounts).reduce((a, b) => a + b, 0)
                  : categoryCounts[pill.id];
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => void setCategory(pill.id)}
                  className={`shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition cursor-pointer ${
                    active
                      ? pill.activeClass
                      : 'bg-black/5 dark:bg-white/8 text-zinc-600 dark:text-zinc-300 hover:bg-black/10 dark:hover:bg-white/12'
                  }`}
                >
                  <Icon className="w-3 h-3" />
                  <span>{pill.label}</span>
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

      {/* Virtualized Message List */}
      <div
        ref={parentRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto mac-scrollbar relative"
      >
        {displayMessages.length === 0 && !loadingList ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 text-zinc-400 dark:text-zinc-500">
            <p className="text-sm font-medium">
              {accounts.length === 0 ? '欢迎使用 openMail' : '当前视图暂无邮件'}
            </p>
            <p className="text-xs mt-1">
              {accounts.length === 0
                ? '添加邮箱账号后，邮件将按主要/交易/更新/推广自动分类呈现'
                : '可切换分类胶囊、账号或取消「未读」筛选'}
            </p>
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
                    onClick={() => void selectMessage(msg.id)}
                    className={`w-full h-full text-left px-2.5 py-2 rounded-xl transition flex flex-col justify-between cursor-pointer border ${
                      selected
                        ? 'bg-[#007aff] text-white border-transparent shadow-sm'
                        : 'bg-transparent hover:bg-black/4 dark:hover:bg-white/6 border-transparent border-b-black/5 dark:border-b-white/5 text-zinc-900 dark:text-zinc-100'
                    }`}
                  >
                    {/* Top row: Unread dot + Account dot + Sender + Time */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            msg.isUnread
                              ? selected
                                ? 'bg-white'
                                : 'bg-[#007aff]'
                              : 'bg-transparent'
                          }`}
                        />
                        {acc && (
                          <span
                            className="w-1.5 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: selected ? '#ffffff' : acc.colorHex }}
                            title={acc.email}
                          />
                        )}
                        <span
                          className={`text-[13px] truncate ${
                            msg.isUnread ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          {msg.senderName || msg.senderEmail}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {msg.hasAttachments && (
                          <Paperclip
                            className={`w-3 h-3 ${selected ? 'text-white/80' : 'text-zinc-400'}`}
                          />
                        )}
                        {msg.isFlagged && (
                          <Star
                            className={`w-3 h-3 fill-current ${
                              selected ? 'text-amber-200' : 'text-orange-500'
                            }`}
                          />
                        )}
                        <span
                          className={`text-[11px] tabular-nums ${
                            selected ? 'text-white/85' : 'text-zinc-400 dark:text-zinc-500'
                          }`}
                        >
                          {formatRelativeTime(msg.receivedAt)}
                        </span>
                      </div>
                    </div>

                    {/* Subject */}
                    <div
                      className={`text-[12.5px] truncate pl-3.5 ${
                        msg.isUnread ? 'font-semibold' : 'font-normal'
                      } ${selected ? 'text-white' : 'text-zinc-800 dark:text-zinc-200'}`}
                    >
                      {msg.subject}
                    </div>

                    {/* Snippet */}
                    <div
                      className={`text-[11.5px] truncate pl-3.5 ${
                        selected ? 'text-white/80' : 'text-zinc-500 dark:text-zinc-400'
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
    </section>
  );
}
