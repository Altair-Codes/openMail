import { useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Archive,
  Flag,
  Forward,
  Minus,
  Moon,
  PenSquare,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Settings,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { isTauriEnvironment, mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import { isWindowsRuntime } from '../../utils/sanitizeMailHtml';

interface TitleBarProps {
  onOpenSettings: () => void;
  onOpenAddAccount: () => void;
}

export function TitleBar({ onOpenSettings, onOpenAddAccount }: TitleBarProps) {
  const {
    settings,
    accounts,
    selectedMessageDetail,
    selectedAccountId,
    searchKeyword,
    searchLatencyMs,
    syncing,
    runSearch,
    clearSearch,
    syncNow,
    toggleMessageFlagged,
    moveMessage,
    updateSettings,
  } = useMailStore();

  const [isMaximized, setIsMaximized] = useState(false);
  const showWinControls = isWindowsRuntime() || settings.previewWin11Controls;
  const isMacTrafficReserved = !showWinControls;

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

  const cycleTheme = () => {
    const next =
      settings.theme === 'system'
        ? 'dark'
        : settings.theme === 'dark'
          ? 'light'
          : 'system';
    void updateSettings({ theme: next });
  };

  return (
    <header
      data-tauri-drag-region
      className="h-12 shrink-0 flex items-center justify-between px-3 border-b border-black/8 dark:border-white/10 bg-white/75 dark:bg-zinc-900/75 backdrop-blur-xl z-20"
    >
      {/* Left: macOS traffic lights spacer + Compose / Sync */}
      <div className="flex items-center gap-1.5" data-tauri-drag-region>
        {isMacTrafficReserved && <div className="w-[70px] shrink-0" data-tauri-drag-region />}
        <button
          type="button"
          onClick={() => void mailApi.windowOpenCompose('new', null, selectedAccountId)}
          title="撰写新邮件 (支持 Alt+1~9 切换发件账号)"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white text-xs font-medium shadow-xs transition cursor-pointer"
        >
          <PenSquare className="w-3.5 h-3.5" />
          <span>写邮件</span>
        </button>

        <button
          type="button"
          onClick={() => void syncNow(selectedAccountId)}
          title="立即同步全部或当前账号"
          className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin text-[#007aff]' : ''}`} />
        </button>

        {settings.demoMode ? (
          <button
            type="button"
            onClick={onOpenAddAccount}
            className="ml-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25 hover:bg-amber-500/25 transition cursor-pointer"
          >
            Demo 模式 · 接入真实邮箱
          </button>
        ) : (
          accounts.length === 0 && (
            <button
              type="button"
              onClick={onOpenAddAccount}
              className="ml-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#007aff]/12 text-[#007aff] dark:text-sky-300 border border-[#007aff]/25 hover:bg-[#007aff]/20 transition cursor-pointer"
            >
              + 接入首个邮箱
            </button>
          )
        )}
      </div>

      {/* Center: Quick message actions + Search */}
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
            className="w-full h-8 pl-8 pr-16 rounded-lg bg-black/5 dark:bg-white/8 text-xs text-zinc-800 dark:text-zinc-100 placeholder:text-zinc-400 border border-transparent focus:border-[#007aff]/50 focus:bg-white dark:focus:bg-zinc-800 focus:outline-none transition"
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

      {/* Right: Theme / Settings / Windows 11 Native Window Controls */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={cycleTheme}
          title={`主题模式：${settings.theme}`}
          className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 transition cursor-pointer"
        >
          {settings.theme === 'dark' ? (
            <Moon className="w-4 h-4" />
          ) : (
            <Sun className="w-4 h-4" />
          )}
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
