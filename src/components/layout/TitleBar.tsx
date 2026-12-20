import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Archive,
  ArrowDownToLine,
  ChevronDown,
  Flag,
  Forward,
  Loader2,
  Minus,
  Moon,
  PenSquare,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Settings,
  Sparkles,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { isTauriEnvironment, mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import { isWindowsRuntime } from '../../utils/sanitizeMailHtml';
import { resolveEffectiveDark } from '../../utils/themeTransition';

interface TitleBarProps {
  onOpenSettings: () => void;
  onOpenAddAccount: () => void;
  onOpenAiDigest?: () => void;
}

export function TitleBar({ onOpenSettings, onOpenAddAccount, onOpenAiDigest }: TitleBarProps) {
  const {
    settings,
    accounts,
    selectedMessageDetail,
    selectedAccountId,
    searchKeyword,
    searchLatencyMs,
    syncing,
    aiDigestJob,
    updateStatus,
    availableUpdate,
    updateProgress,
    runSearch,
    clearSearch,
    syncNow,
    toggleMessageFlagged,
    moveMessage,
    setThemeWithTransition,
  } = useMailStore();

  const [isMaximized, setIsMaximized] = useState(false);
  const [composeMenuOpen, setComposeMenuOpen] = useState(false);
  const showWinControls = isWindowsRuntime() || settings.previewWin11Controls;
  const hasAccounts = accounts.length > 0;
  const isDark = resolveEffectiveDark(settings.theme);

  useEffect(() => {
    if (!composeMenuOpen) return;
    const closeMenu = () => setComposeMenuOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    window.addEventListener('pointerdown', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [composeMenuOpen]);

  const handleMinimize = async () => {
    if (!isTauriEnvironment()) return;
    await getCurrentWindow().minimize();
  };

  const handleMaximize = async () => {
    if (!isTauriEnvironment()) return;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    setIsMaximized(await win.isMaximized());
  };

  const handleClose = async () => {
    if (!isTauriEnvironment()) return;
    await getCurrentWindow().close();
  };

  const toggleTheme = () => {
    const next = isDark ? 'light' : 'dark';
    void setThemeWithTransition(next);
  };

  return (
    <header
      data-tauri-drag-region
      className="h-11 shrink-0 flex items-center justify-between px-3.5 border-b border-black/8 dark:border-white/10 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-xl z-20"
    >
      {/* Left: Compose / Sync / Demo badge */}
      <div className="flex items-center gap-1.5" data-tauri-drag-region>
        <div className="relative flex items-center">
          <button
            type="button"
            disabled={!hasAccounts}
            onClick={() =>
              void mailApi.windowOpenCompose(
                'new',
                null,
                selectedAccountId ?? settings.defaultSendAccountId,
              )
            }
            title={hasAccounts ? '撰写新邮件 (支持 Alt+1~9 切换发件账号)' : '请先添加邮箱账号'}
            className={`flex items-center gap-1.5 pl-2.5 pr-2 py-1.5 bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-45 text-white text-xs font-medium shadow-xs transition cursor-pointer ${
              hasAccounts ? 'rounded-l-lg' : 'rounded-lg pr-2.5'
            }`}
          >
            <PenSquare className="w-3.5 h-3.5" />
            <span>写邮件</span>
          </button>
          {hasAccounts && (
            <button
              type="button"
              aria-label="选择发件邮箱撰写新邮件"
              aria-expanded={composeMenuOpen}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setComposeMenuOpen((v) => !v)}
              title="选择发件邮箱"
              className="flex items-center justify-center px-1.5 py-1.5 self-stretch rounded-r-lg bg-[#007aff] hover:bg-[#0066d6] border-l border-white/20 text-white shadow-xs transition cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          )}
          {composeMenuOpen && hasAccounts && (
            <div
              role="menu"
              onPointerDown={(e) => e.stopPropagation()}
              className="absolute left-0 top-full mt-1.5 z-50 w-64 py-1.5 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-black/10 dark:border-white/12 shadow-2xl text-xs text-zinc-800 dark:text-zinc-100"
            >
              <div className="px-3 py-1 text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400 border-b border-black/6 dark:border-white/8 mb-1">
                选择发件邮箱撰写
              </div>
              <div className="max-h-64 overflow-y-auto mac-scrollbar">
                {accounts.map((acc) => {
                  const isDefault = settings.defaultSendAccountId === acc.id;
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setComposeMenuOpen(false);
                        void mailApi.windowOpenCompose('new', null, acc.id);
                      }}
                      className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#007aff] hover:text-white transition text-left cursor-pointer group"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: acc.colorHex }}
                      />
                      <span className="flex-1 min-w-0">
                        <span className="block font-medium truncate">{acc.displayName}</span>
                        <span className="block text-[10.5px] text-zinc-500 dark:text-zinc-400 group-hover:text-white/80 truncate">
                          {acc.email}
                        </span>
                      </span>
                      {isDefault && (
                        <span className="px-1.5 py-0.2 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 group-hover:bg-white/25 group-hover:text-white shrink-0">
                          默认
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {hasAccounts && (
          <button
            type="button"
            disabled={syncing}
            aria-label={syncing ? '正在刷新邮件' : '刷新邮件'}
            aria-busy={syncing}
            onClick={() => void syncNow(selectedAccountId)}
            title={
              syncing
                ? '正在同步邮件...'
                : selectedAccountId
                  ? '刷新当前账号邮件 (Ctrl/⌘+R)'
                  : '刷新全部账号邮件 (Ctrl/⌘+R)'
            }
            className={`p-1.5 rounded-lg transition ${
              syncing
                ? 'bg-[#007aff]/12 dark:bg-sky-400/15 text-[#007aff] dark:text-sky-300 cursor-wait'
                : 'hover:bg-black/6 dark:hover:bg-white/10 text-zinc-700 dark:text-zinc-200 cursor-pointer'
            }`}
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
          </button>
        )}

        {hasAccounts && onOpenAiDigest && (
          <button
            type="button"
            onClick={onOpenAiDigest}
            title={
              aiDigestJob
                ? 'AI 摘要正在后台生成中，点击查看进度或停止'
                : 'AI 整理并生成今日邮件摘要'
            }
            className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#007aff]/10 hover:bg-[#007aff]/18 text-[#007aff] dark:text-sky-300 text-xs font-medium transition cursor-pointer"
          >
            {aiDigestJob ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>{aiDigestJob ? '摘要生成中...' : 'AI 摘要'}</span>
          </button>
        )}

        {settings.demoMode && (
          <button
            type="button"
            onClick={onOpenAddAccount}
            className="ml-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25 hover:bg-amber-500/25 transition cursor-pointer"
          >
            Demo 模式 · 接入真实邮箱
          </button>
        )}
      </div>

      {/* Center: Quick message actions + Search (shown when accounts exist) */}
      {hasAccounts ? (
        <div className="flex items-center gap-2 flex-1 max-w-2xl mx-4">
          <div className="flex items-center gap-0.5 border-r border-black/8 dark:border-white/10 pr-2">
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail &&
                void mailApi.windowOpenCompose(
                  'reply',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="回复"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 disabled:opacity-35 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <Reply className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail &&
                void mailApi.windowOpenCompose(
                  'replyAll',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="全部回复"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 disabled:opacity-35 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <ReplyAll className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail &&
                void mailApi.windowOpenCompose(
                  'forward',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="转发"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 disabled:opacity-35 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <Forward className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail && void toggleMessageFlagged(selectedMessageDetail.id)
              }
              title="标旗"
              className={`p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 disabled:opacity-35 transition cursor-pointer ${
                selectedMessageDetail?.isFlagged
                  ? 'text-orange-500'
                  : 'text-zinc-700 dark:text-zinc-200'
              }`}
            >
              <Flag className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail && void moveMessage(selectedMessageDetail.id, 'archive')
              }
              title="归档"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 disabled:opacity-35 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <Archive className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!selectedMessageDetail}
              onClick={() =>
                selectedMessageDetail && void moveMessage(selectedMessageDetail.id, 'trash')
              }
              title="移至废纸篓"
              className="p-1.5 rounded-lg hover:bg-rose-500/15 disabled:opacity-35 text-zinc-700 hover:text-rose-600 dark:text-zinc-200 transition cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          {/* Global FTS5 Search Input */}
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchKeyword}
              onChange={(e) => void runSearch(e.target.value)}
              placeholder="跨全部账号极速搜索发件人、主题或正文..."
              className="w-full h-7.5 pl-8 pr-16 rounded-lg bg-black/5 dark:bg-white/8 text-xs text-zinc-800 dark:text-zinc-100 placeholder:text-zinc-400 border border-transparent focus:border-[#007aff]/50 focus:bg-white dark:focus:bg-zinc-800 focus:outline-none transition"
            />
            {searchKeyword && (
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {searchLatencyMs !== null && (
                  <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono">
                    {searchLatencyMs}ms
                  </span>
                )}
                <button
                  type="button"
                  onClick={clearSearch}
                  className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-zinc-400 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1" data-tauri-drag-region />
      )}

      {/* Right: Theme / Settings / Windows 11 Native Window Controls */}
      <div className="flex items-center gap-1">
        {availableUpdate &&
          (updateStatus === 'available' ||
            updateStatus === 'downloading' ||
            updateStatus === 'installing') && (
            <button
              type="button"
              onClick={onOpenSettings}
              title={`发现新版本 v${availableUpdate.version}，点击打开设置下载并重启更新`}
              className="mr-1 flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 transition cursor-pointer"
            >
              <ArrowDownToLine className="w-3 h-3" />
              <span>
                {updateStatus === 'downloading'
                  ? `更新中 ${updateProgress.percent ?? 0}%`
                  : updateStatus === 'installing'
                    ? '正在安装…'
                    : `新版本 v${availableUpdate.version}`}
              </span>
            </button>
          )}

        <button
          type="button"
          onClick={toggleTheme}
          title={isDark ? '切换为白天模式（右下→左上柔焦退潮）' : '切换为黑夜模式（左上→右下椭圆侵蚀）'}
          className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 transition cursor-pointer"
        >
          {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="系统设置、代理与账户管理"
          className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 transition cursor-pointer"
        >
          <Settings className="w-4 h-4" />
        </button>

        {showWinControls && (
          <div className="flex items-center ml-2 pl-2 border-l border-black/8 dark:border-white/10">
            <button
              type="button"
              onClick={() => void handleMinimize()}
              aria-label="最小化"
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-black/8 dark:hover:bg-white/10 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleMaximize()}
              aria-label={isMaximized ? '还原' : '最大化'}
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-black/8 dark:hover:bg-white/10 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void handleClose()}
              aria-label="关闭"
              className="w-9 h-8 flex items-center justify-center rounded-md hover:bg-rose-600 hover:text-white text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
