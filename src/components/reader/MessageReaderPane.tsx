import { useMemo, useState } from 'react';
import {
  Archive,
  Download,
  Eye,
  Flag,
  Forward,
  KeyRound,
  Lock,
  Mail,
  MailOpen,
  Paperclip,
  Plus,
  Reply,
  ReplyAll,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import { prepareMailHtmlForIframe } from '../../utils/sanitizeMailHtml';

interface MessageReaderPaneProps {
  onOpenAddAccount?: () => void;
  onEnableDemo?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getInitials(name: string | null, email: string): string {
  const source = (name || email).trim();
  if (!source) return '?';
  return source.slice(0, 2).toUpperCase();
}

export function MessageReaderPane({
  onOpenAddAccount,
  onEnableDemo,
}: MessageReaderPaneProps = {}) {
  const {
    accounts,
    settings,
    selectedMessageDetail,
    detailLoading,
    allowRemoteImagesByMsgId,
    allowRemoteImagesForMessage,
    revokeRemoteImagesForMessage,
    updateSettings,
    toggleMessageUnread,
    toggleMessageFlagged,
    moveMessage,
    showToast,
  } = useMailStore();

  const [downloadingAttId, setDownloadingAttId] = useState<string | null>(null);

  const account = accounts.find((a) => a.id === selectedMessageDetail?.accountId);

  const isDark = useMemo(() => {
    if (settings.theme === 'dark') return true;
    if (settings.theme === 'light') return false;
    return (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches
    );
  }, [settings.theme]);

  const allowRemote = selectedMessageDetail
    ? settings.autoLoadRemoteImages || Boolean(allowRemoteImagesByMsgId[selectedMessageDetail.id])
    : false;

  const handleToggleAutoLoadImages = () => {
    if (!selectedMessageDetail) return;
    const next = !settings.autoLoadRemoteImages;
    if (!next) {
      revokeRemoteImagesForMessage(selectedMessageDetail.id);
    }
    void updateSettings({ autoLoadRemoteImages: next });
    showToast(
      next
        ? '已开启自动经本地代理安全加载远程图片'
        : '已关闭自动加载，后续将默认拦截远程图片',
    );
  };

  const sanitized = useMemo(() => {
    if (!selectedMessageDetail) return null;
    return prepareMailHtmlForIframe({
      rawHtml: selectedMessageDetail.bodyHtml,
      plainTextFallback: selectedMessageDetail.bodyText,
      accountId: selectedMessageDetail.accountId,
      allowRemoteImages: allowRemote,
      darkMode: isDark,
      demoMode: settings.demoMode,
    });
  }, [selectedMessageDetail, allowRemote, isDark, settings.demoMode]);

  const handleDownloadAttachment = async (attId: string) => {
    setDownloadingAttId(attId);
    try {
      const savedPath = await mailApi.attachmentDownload(attId, settings.demoMode);
      showToast(`附件处理完成：${savedPath}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingAttId(null);
    }
  };

  if (detailLoading) {
    return (
      <main className="flex-1 h-full flex items-center justify-center bg-white dark:bg-zinc-950 text-zinc-400 text-sm">
        正在解密并加载邮件正文...
      </main>
    );
  }

  if (!selectedMessageDetail || !sanitized) {
    if (accounts.length === 0) {
      return (
        <main className="flex-1 h-full flex flex-col items-center justify-center bg-white dark:bg-zinc-950 px-8">
          <div className="max-w-lg w-full rounded-2xl border border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/60 p-7 space-y-5 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[#007aff]/12 text-[#007aff] flex items-center justify-center">
                <Mail className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  欢迎使用 openMail
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  本地零明文加密 · 多账号稳定保活 · 远程隐私代理
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/8 space-y-1">
                <div className="font-medium flex items-center gap-1.5 text-zinc-800 dark:text-zinc-200">
                  <KeyRound className="w-3.5 h-3.5 text-[#007aff]" />
                  <span>三层加密隔离</span>
                </div>
                <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  凭据存系统钥匙串/DPAPI，数据库与缓存正文全量 AES-256 / AEAD 加密。
                </p>
              </div>
              <div className="p-3 rounded-xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/8 space-y-1">
                <div className="font-medium flex items-center gap-1.5 text-zinc-800 dark:text-zinc-200">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                  <span>远程追踪拦截</span>
                </div>
                <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  默认阻断外链图与追踪像素，点击后通过本地代理剥离 Referer/Cookie 加载。
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onOpenAddAccount}
                className="flex-1 flex items-center justify-center gap-1.5 h-9 px-4 rounded-xl bg-[#007aff] hover:bg-[#0066d6] text-white text-xs font-medium shadow-xs transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>添加第一个邮箱账号</span>
              </button>
              <button
                type="button"
                onClick={onEnableDemo}
                className="flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200 text-xs font-medium transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                <span>加载演示数据试用</span>
              </button>
            </div>

            <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
              支持 Gmail (OAuth2 PKCE)、iCloud、163 网易（自动 IMAP ID 握手）、QQ 邮箱及自定义 IMAP/SMTP，支持按账号配置独立 SOCKS5/HTTP 代理。
            </p>
          </div>
        </main>
      );
    }

    return (
      <main className="flex-1 h-full flex flex-col items-center justify-center bg-white dark:bg-zinc-950 text-zinc-400 dark:text-zinc-500 px-6 text-center">
        <Mail className="w-10 h-10 mb-3 opacity-35" />
        <p className="text-sm font-medium">选择一封邮件开始阅读</p>
        <p className="text-xs mt-1 max-w-sm">
          所有邮件正文在本地经 SQLCipher + ChaCha20-Poly1305 加密保护，并在零脚本沙箱中隔离渲染。
        </p>
      </main>
    );
  }

  const fullTime = new Date(selectedMessageDetail.receivedAt * 1000).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <main className="flex-1 min-w-0 h-full flex flex-col bg-white dark:bg-zinc-950 overflow-hidden">
      {/* Message Header */}
      <div className="px-6 py-4 border-b border-black/6 dark:border-white/8 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1.5">
              {account && (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-black/5 dark:bg-white/8 text-zinc-700 dark:text-zinc-300">
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: account.colorHex }}
                  />
                  <span>{account.email}</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                <Lock className="w-3 h-3" />
                沙箱阅读
              </span>
            </div>
            <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 leading-snug select-text">
              {selectedMessageDetail.subject}
            </h1>
          </div>

          {/* Inline quick actions */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                void mailApi.windowOpenCompose(
                  'reply',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="回复"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
            >
              <Reply className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                void mailApi.windowOpenCompose(
                  'replyAll',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="全部回复"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
            >
              <ReplyAll className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() =>
                void mailApi.windowOpenCompose(
                  'forward',
                  selectedMessageDetail.id,
                  selectedMessageDetail.accountId,
                )
              }
              title="转发"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
            >
              <Forward className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void toggleMessageUnread(selectedMessageDetail.id)}
              title={selectedMessageDetail.isUnread ? '标为已读' : '标为未读'}
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
            >
              {selectedMessageDetail.isUnread ? (
                <MailOpen className="w-4 h-4" />
              ) : (
                <Mail className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void toggleMessageFlagged(selectedMessageDetail.id)}
              title="标旗"
              className={`p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer ${
                selectedMessageDetail.isFlagged
                  ? 'text-orange-500'
                  : 'text-zinc-600 dark:text-zinc-300'
              }`}
            >
              <Flag className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void moveMessage(selectedMessageDetail.id, 'archive')}
              title="归档"
              className="p-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-zinc-600 dark:text-zinc-300 cursor-pointer"
            >
              <Archive className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void moveMessage(selectedMessageDetail.id, 'trash')}
              title="移至废纸篓"
              className="p-1.5 rounded-lg hover:bg-rose-500/12 text-zinc-600 hover:text-rose-600 dark:text-zinc-300 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sender row */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-semibold shrink-0"
              style={{ backgroundColor: account?.colorHex ?? '#007aff' }}
            >
              {getInitials(selectedMessageDetail.senderName, selectedMessageDetail.senderEmail)}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm">
                <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate select-text">
                  {selectedMessageDetail.senderName || selectedMessageDetail.senderEmail}
                </span>
                <span className="text-xs text-zinc-500 dark:text-zinc-400 truncate select-text">
                  &lt;{selectedMessageDetail.senderEmail}&gt;
                </span>
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate select-text">
                收件人：
                {selectedMessageDetail.recipients
                  .map((r) => (r.name ? `${r.name} <${r.email}>` : r.email))
                  .join('、')}
              </div>
            </div>
          </div>

          <span className="text-xs text-zinc-500 dark:text-zinc-400 shrink-0 tabular-nums">
            {fullTime}
          </span>
        </div>

        {/* Remote Privacy Proxy Banner */}
        {sanitized.hasRemoteContent && (
          <div
            className={`flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs border ${
              allowRemote
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                : 'bg-sky-500/10 border-sky-500/25 text-sky-900 dark:text-sky-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {settings.autoLoadRemoteImages
                  ? `已开启自动代理安全加载（剥离 Referer/Cookie/UA，已拦截 ${sanitized.blockedTrackerCount} 个追踪像素）`
                  : allowRemote
                    ? `已通过 mail-img:// 本地代理安全加载远程图片（剥离 Referer/Cookie/UA，已拦截 ${sanitized.blockedTrackerCount} 个追踪像素）`
                    : `已默认阻止 ${sanitized.blockedRemoteCount} 张远程图片与 ${sanitized.blockedTrackerCount} 个疑似 1×1 追踪像素`}
              </span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              {!allowRemote && (
                <button
                  type="button"
                  onClick={() => allowRemoteImagesForMessage(selectedMessageDetail.id)}
                  className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-medium transition cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>经本地代理安全加载</span>
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoLoadRemoteImages}
                aria-label="自动经本地代理安全加载远程图片"
                title={
                  settings.autoLoadRemoteImages
                    ? '关闭后恢复默认拦截远程图片'
                    : '开启后打开邮件自动经本地代理安全加载图片'
                }
                onClick={handleToggleAutoLoadImages}
                className="inline-flex items-center gap-1.5 cursor-pointer select-none"
              >
                <span className="text-[11px] font-medium opacity-90">自动加载</span>
                <span
                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                    settings.autoLoadRemoteImages
                      ? 'bg-emerald-600'
                      : 'bg-zinc-400/60 dark:bg-zinc-600'
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow-xs transition-transform ${
                      settings.autoLoadRemoteImages ? 'translate-x-3.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Attachments */}
        {selectedMessageDetail.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {selectedMessageDetail.attachments.map((att) => (
              <button
                key={att.id}
                type="button"
                disabled={downloadingAttId === att.id}
                onClick={() => void handleDownloadAttachment(att.id)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/12 bg-black/3 dark:bg-white/5 hover:bg-black/6 dark:hover:bg-white/10 text-xs text-zinc-700 dark:text-zinc-200 transition cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5 text-zinc-400" />
                <span className="font-medium max-w-[180px] truncate">{att.filename}</span>
                <span className="text-zinc-400">{formatBytes(att.sizeBytes)}</span>
                <Download className="w-3.5 h-3.5 text-[#007aff]" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Sandboxed Email HTML Frame */}
      <div className="flex-1 min-h-0 px-6 py-4 overflow-hidden">
        <iframe
          title={`mail-body-${selectedMessageDetail.id}`}
          sandbox="allow-same-origin allow-popups"
          srcDoc={sanitized.srcDoc}
          className="w-full h-full border-0 bg-transparent"
        />
      </div>
    </main>
  );
}
