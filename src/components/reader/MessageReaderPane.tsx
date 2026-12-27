import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Cloud,
  Download,
  Eye,
  Flag,
  Forward,
  KeyRound,
  Languages,
  Loader2,
  Lock,
  Mail,
  MailOpen,
  Paperclip,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type {
  AiTranslateResult,
  AiTranslateTargetLang,
  TranslateEngine,
} from '../../types/mail';
import { openExternalUrl } from '../../utils/accountDiagnostics';
import { prepareMailHtmlForIframe } from '../../utils/sanitizeMailHtml';

interface MessageReaderPaneProps {
  onOpenAddAccount?: () => void;
  onOpenSyncSettings?: () => void;
  onOpenAiSettings?: () => void;
}

const TARGET_LANG_OPTIONS: { id: AiTranslateTargetLang; label: string }[] = [
  { id: 'zh-CN', label: '简体中文' },
  { id: 'en', label: 'English' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
];

function inferDefaultTargetLang(subject: string, bodyText: string): AiTranslateTargetLang {
  const sample = `${subject} ${bodyText.slice(0, 600)}`;
  const cjkMatches = sample.match(/[\u4e00-\u9fff]/g)?.length ?? 0;
  const nonSpaceLen = sample.replace(/\s+/g, '').length;
  if (nonSpaceLen > 0 && cjkMatches / nonSpaceLen > 0.25) {
    return 'en';
  }
  return 'zh-CN';
}

function renderTranslatedLineWithLinks(line: string, lineIdx: number) {
  const urlRe = /(https?:\/\/[^\s)>"'<>]+)/g;
  const parts = line.split(urlRe);
  return parts.map((part, idx) => {
    if (/^https?:\/\//.test(part)) {
      return (
        <button
          key={`${lineIdx}-${idx}`}
          type="button"
          onClick={() => void openExternalUrl(part)}
          className="text-[#007aff] dark:text-sky-400 hover:underline break-all text-left inline cursor-pointer"
        >
          {part}
        </button>
      );
    }
    return <span key={`${lineIdx}-${idx}`}>{part}</span>;
  });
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
  onOpenSyncSettings,
  onOpenAiSettings,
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
  const translationCacheRef = useRef<Map<string, AiTranslateResult>>(new Map());
  const iframeCleanupRef = useRef<WeakMap<HTMLIFrameElement, () => void>>(new WeakMap());
  const [translateTargetLang, setTranslateTargetLang] = useState<AiTranslateTargetLang>('zh-CN');
  const [translateEngine, setTranslateEngine] = useState<TranslateEngine>('direct');
  const [translationViewMode, setTranslationViewMode] = useState<'original' | 'translated' | 'bilingual'>('original');
  const [translation, setTranslation] = useState<AiTranslateResult | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateElapsedSec, setTranslateElapsedSec] = useState(0);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [needAiSetup, setNeedAiSetup] = useState(false);

  const attachIframeLinkInterceptor = useCallback(
    (iframe: HTMLIFrameElement | null) => {
      if (!iframe) return;
      const prevCleanup = iframeCleanupRef.current.get(iframe);
      if (prevCleanup) {
        prevCleanup();
        iframeCleanupRef.current.delete(iframe);
      }

      let doc: Document | null = null;
      try {
        doc = iframe.contentDocument;
      } catch {
        return;
      }
      if (!doc) return;

      const handleLinkEvent = (ev: MouseEvent) => {
        if (ev.type === 'auxclick' && ev.button !== 1) return;
        // Avoid parent-realm `instanceof Element` / `instanceof Node`, which returns false for iframe targets
        const rawTarget = ev.target as {
          closest?: (selector: string) => Element | null;
          parentElement?: { closest?: (selector: string) => Element | null } | null;
        } | null;
        const anchor = (
          typeof rawTarget?.closest === 'function'
            ? rawTarget.closest('a[href]')
            : typeof rawTarget?.parentElement?.closest === 'function'
              ? rawTarget.parentElement.closest('a[href]')
              : null
        ) as HTMLAnchorElement | null;
        if (!anchor) return;
        const rawHref = (anchor.getAttribute('href') ?? '').trim();
        const href = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref;
        if (!/^https?:\/\/|^mailto:/i.test(href)) return;

        ev.preventDefault();
        ev.stopPropagation();
        void openExternalUrl(href).catch((err) => {
          showToast(
            `打开外部链接失败：${err instanceof Error ? err.message : String(err)}`,
          );
        });
      };

      doc.addEventListener('click', handleLinkEvent, true);
      doc.addEventListener('auxclick', handleLinkEvent, true);
      iframeCleanupRef.current.set(iframe, () => {
        doc?.removeEventListener('click', handleLinkEvent, true);
        doc?.removeEventListener('auxclick', handleLinkEvent, true);
      });
    },
    [showToast],
  );

  const activeAiProvider = useMemo(
    () =>
      settings.aiProviders.find(
        (p) => p.id === settings.activeAiProviderId && p.apiKeyConfigured,
      ) ??
      settings.aiProviders.find((p) => p.apiKeyConfigured) ??
      null,
    [settings.aiProviders, settings.activeAiProviderId],
  );

  useEffect(() => {
    if (!selectedMessageDetail) {
      setTranslation(null);
      setTranslationViewMode('original');
      setTranslateError(null);
      setNeedAiSetup(false);
      return;
    }
    const defaultLang = inferDefaultTargetLang(
      selectedMessageDetail.subject,
      selectedMessageDetail.bodyText || '',
    );
    setTranslateTargetLang(defaultLang);
    setTranslateEngine('direct');
    setTranslation(
      translationCacheRef.current.get(`${selectedMessageDetail.id}:direct:${defaultLang}`) ?? null,
    );
    setTranslationViewMode('original');
    setTranslateError(null);
    setNeedAiSetup(false);
  }, [selectedMessageDetail?.id]);

  useEffect(() => {
    if (!translating) {
      setTranslateElapsedSec(0);
      return;
    }
    setTranslateElapsedSec(0);
    const timer = window.setInterval(() => {
      setTranslateElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [translating]);

  const runTranslate = async (
    lang: AiTranslateTargetLang,
    force = false,
    engine: TranslateEngine = translateEngine,
  ) => {
    if (!selectedMessageDetail) return;
    if (engine === 'ai' && !activeAiProvider) {
      setNeedAiSetup(true);
      setTranslateError(null);
      setTranslateEngine('ai');
      return;
    }
    const cacheKey = `${selectedMessageDetail.id}:${engine}:${lang}`;
    if (!force) {
      const cached = translationCacheRef.current.get(cacheKey);
      if (cached) {
        setTranslation(cached);
        setTranslateEngine(engine);
        setTranslateTargetLang(lang);
        setTranslationViewMode('translated');
        setTranslateError(null);
        setNeedAiSetup(false);
        return;
      }
    }

    setTranslating(true);
    setTranslateEngine(engine);
    setTranslateError(null);
    setNeedAiSetup(false);
    setTranslateTargetLang(lang);
    try {
      const res =
        engine === 'direct'
          ? await mailApi.directTranslateMessage({
              messageId: selectedMessageDetail.id,
              targetLang: lang,
            })
          : await mailApi.aiTranslateMessage({
              messageId: selectedMessageDetail.id,
              targetLang: lang,
              providerId: activeAiProvider?.id ?? null,
            });
      translationCacheRef.current.set(cacheKey, res);
      setTranslation(res);
      setTranslationViewMode('translated');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTranslateError(msg);
    } finally {
      setTranslating(false);
    }
  };

  const handleOneClickTranslate = () => {
    if (!selectedMessageDetail || translating) return;
    if (translation && translationViewMode !== 'original') {
      setTranslationViewMode('original');
      return;
    }
    if (translation) {
      setTranslationViewMode('translated');
      return;
    }
    void runTranslate(translateTargetLang, false, translateEngine);
  };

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
              {onOpenSyncSettings && (
                <button
                  type="button"
                  onClick={onOpenSyncSettings}
                  className="flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-xl border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200 text-xs font-medium transition cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5 text-[#007aff]" />
                  <span>从远程同步恢复</span>
                </button>
              )}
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
              <button
                type="button"
                disabled={translating}
                onClick={handleOneClickTranslate}
                title={
                  translation && translationViewMode !== 'original'
                    ? '切回原文'
                    : `一键翻译为${TARGET_LANG_OPTIONS.find((l) => l.id === translateTargetLang)?.label ?? '简体中文'}`
                }
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium border transition cursor-pointer disabled:opacity-60 disabled:cursor-wait ${
                  translation && translationViewMode !== 'original'
                    ? 'bg-[#007aff] text-white border-transparent shadow-2xs'
                    : 'bg-[#007aff]/10 hover:bg-[#007aff]/18 border-[#007aff]/25 text-[#007aff] dark:text-sky-300'
                }`}
              >
                {translating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Languages className="w-3 h-3" />
                )}
                <span>
                  {translating
                    ? '翻译中...'
                    : translation && translationViewMode !== 'original'
                      ? '查看原文'
                      : '一键翻译'}
                </span>
              </button>
            </div>
            <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 leading-snug select-text">
              {translation && translationViewMode !== 'original'
                ? translation.translatedSubject
                : selectedMessageDetail.subject}
            </h1>
            {translation &&
              translationViewMode !== 'original' &&
              translation.translatedSubject !== selectedMessageDetail.subject && (
                <p className="text-xs text-zinc-400 dark:text-zinc-500 mt-0.5 select-text">
                  原文：{selectedMessageDetail.subject}
                </p>
              )}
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

        {/* AI Translation Controls / Setup Hint / Error Banner */}
        {needAiSetup && (
          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs bg-amber-500/10 border border-amber-500/25 text-amber-900 dark:text-amber-200">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="truncate">
                尚未配置 AI 厂商 API Key。切换「AI 精译」需先在设置配置厂商；也可以直接点击「使用免费直译」免配置翻译。
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void runTranslate(translateTargetLang, false, 'direct')}
                className="px-2.5 py-1 rounded-lg border border-amber-500/35 hover:bg-amber-500/15 text-amber-900 dark:text-amber-100 font-medium cursor-pointer"
              >
                使用免费直译
              </button>
              {onOpenAiSettings && (
                <button
                  type="button"
                  onClick={onOpenAiSettings}
                  className="px-2.5 py-1 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-medium cursor-pointer"
                >
                  前往配置 AI 模型
                </button>
              )}
              <button
                type="button"
                aria-label="关闭翻译提示"
                onClick={() => setNeedAiSetup(false)}
                className="p-0.5 rounded hover:bg-black/8 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {translateError && (
          <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-xs bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span className="break-all">{translateError}</span>
            </div>
            <button
              type="button"
              onClick={() => void runTranslate(translateTargetLang, true)}
              className="shrink-0 font-medium underline cursor-pointer"
            >
              重试
            </button>
          </div>
        )}

        {translation && (
          <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-1.5 rounded-xl text-xs bg-[#007aff]/[0.06] dark:bg-sky-400/10 border border-[#007aff]/20 text-zinc-800 dark:text-zinc-200">
            <div className="flex items-center gap-2 min-w-0">
              <Languages className="w-3.5 h-3.5 text-[#007aff] shrink-0" />
              <span className="text-[11px] font-medium truncate">
                {translation.providerName}
                {translation.model ? ` (${translation.model})` : ''}
              </span>
              <div className="inline-flex items-center rounded-lg bg-black/5 dark:bg-white/8 p-0.5 text-[10.5px] shrink-0">
                {(
                  [
                    { id: 'direct', label: '快捷直译' },
                    { id: 'ai', label: 'AI 精译' },
                  ] as const
                ).map((eng) => (
                  <button
                    key={eng.id}
                    type="button"
                    disabled={translating}
                    onClick={() => void runTranslate(translateTargetLang, false, eng.id)}
                    className={`px-2 py-0.5 rounded-md font-medium transition cursor-pointer disabled:opacity-50 ${
                      translateEngine === eng.id
                        ? 'bg-white dark:bg-zinc-800 text-[#007aff] dark:text-sky-300 shadow-2xs'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                    }`}
                  >
                    {eng.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="inline-flex items-center rounded-lg bg-black/5 dark:bg-white/8 p-0.5 text-[11px]">
                {(
                  [
                    { id: 'translated', label: '仅译文' },
                    { id: 'bilingual', label: '双语对照' },
                    { id: 'original', label: '查看原文' },
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setTranslationViewMode(mode.id)}
                    className={`px-2 py-0.5 rounded-md font-medium transition cursor-pointer ${
                      translationViewMode === mode.id
                        ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                        : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
              <select
                aria-label="翻译目标语言"
                value={translateTargetLang}
                disabled={translating}
                onChange={(e) =>
                  void runTranslate(e.target.value as AiTranslateTargetLang, false)
                }
                className="h-6 px-1.5 rounded-md border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 text-[11px] cursor-pointer"
              >
                {TARGET_LANG_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={translating}
                onClick={() => void runTranslate(translateTargetLang, true)}
                title="重新调用 AI 翻译"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-black/10 dark:border-white/12 bg-white/80 dark:bg-zinc-900/80 hover:bg-white dark:hover:bg-zinc-900 text-[11px] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${translating ? 'animate-spin' : ''}`} />
                <span>重新翻译</span>
              </button>
              <button
                type="button"
                aria-label="关闭译文视图"
                onClick={() => {
                  setTranslationViewMode('original');
                  setTranslateError(null);
                }}
                className="p-0.5 rounded hover:bg-black/8 dark:hover:bg-white/10 text-zinc-500 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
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

      {/* Sandboxed Email HTML Frame + Optional AI Translation View & Loading Overlay */}
      <div className="flex-1 min-h-0 relative flex flex-col overflow-hidden">
        {translating && (
          <div
            role="status"
            aria-live="polite"
            aria-label="正在翻译邮件"
            data-testid="reader-translate-overlay"
            className="absolute inset-0 z-20 flex items-center justify-center bg-white/70 dark:bg-zinc-950/70 backdrop-blur-[2px] animate-[openmail-fade-in_150ms_ease-out]"
          >
            <div className="mx-6 px-5 py-4 rounded-2xl bg-white/95 dark:bg-zinc-900/95 border border-black/10 dark:border-white/12 shadow-xl flex flex-col items-center gap-2.5 max-w-xs text-center">
              <div className="w-9 h-9 rounded-2xl bg-[#007aff]/12 dark:bg-sky-400/15 flex items-center justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-[#007aff] dark:text-sky-400" />
              </div>
              <div className="space-y-1">
                <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                  正在翻译邮件...
                </div>
                <div className="text-[11px] text-zinc-600 dark:text-zinc-300">
                  {translateEngine === 'direct'
                    ? '微软 / Google 免费直译'
                    : `${activeAiProvider?.name ?? 'AI 模型'}${activeAiProvider?.model ? ` (${activeAiProvider.model})` : ''}`}
                  {' · '}目标：
                  {TARGET_LANG_OPTIONS.find((l) => l.id === translateTargetLang)?.label ?? '简体中文'}
                </div>
                <div className="text-[10.5px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                  已等待 {translateElapsedSec}s
                </div>
              </div>
            </div>
          </div>
        )}

        {translation && translationViewMode === 'translated' ? (
          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar px-6 py-5">
            <div className="max-w-3xl rounded-2xl border border-black/8 dark:border-white/10 bg-zinc-50/60 dark:bg-zinc-900/60 p-5 text-[14px] leading-relaxed text-zinc-800 dark:text-zinc-100 select-text whitespace-pre-wrap break-words space-y-2">
              {translation.translatedBody.split('\n').map((line, i) => (
                <p key={i} className={line.trim() === '' ? 'h-2' : undefined}>
                  {line.trim() === '' ? null : renderTranslatedLineWithLinks(line, i)}
                </p>
              ))}
            </div>
          </div>
        ) : translation && translationViewMode === 'bilingual' ? (
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row divide-y lg:divide-y-0 lg:divide-x divide-black/8 dark:divide-white/10 overflow-hidden">
            <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar px-5 py-4 space-y-2">
              <div className="text-[11px] font-semibold text-[#007aff] dark:text-sky-400 uppercase tracking-wide">
                译文 ({TARGET_LANG_OPTIONS.find((l) => l.id === translateTargetLang)?.label ?? translateTargetLang})
              </div>
              <div className="text-[13.5px] leading-relaxed text-zinc-800 dark:text-zinc-100 select-text whitespace-pre-wrap break-words space-y-2">
                {translation.translatedBody.split('\n').map((line, i) => (
                  <p key={i} className={line.trim() === '' ? 'h-2' : undefined}>
                    {line.trim() === '' ? null : renderTranslatedLineWithLinks(line, i)}
                  </p>
                ))}
              </div>
            </div>
            <div className="flex-1 min-h-0 flex flex-col px-5 py-4 overflow-hidden">
              <div className="text-[11px] font-semibold text-zinc-400 dark:text-zinc-500 uppercase tracking-wide mb-2 shrink-0">
                原文
              </div>
              <iframe
                ref={attachIframeLinkInterceptor}
                title={`mail-body-${selectedMessageDetail.id}`}
                sandbox="allow-same-origin allow-popups"
                srcDoc={sanitized.srcDoc}
                onLoad={(e) => attachIframeLinkInterceptor(e.currentTarget)}
                className="flex-1 w-full min-h-0 border-0 bg-transparent"
              />
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 px-6 py-4 overflow-hidden">
            <iframe
              ref={attachIframeLinkInterceptor}
              title={`mail-body-${selectedMessageDetail.id}`}
              sandbox="allow-same-origin allow-popups"
              srcDoc={sanitized.srcDoc}
              onLoad={(e) => attachIframeLinkInterceptor(e.currentTarget)}
              className="w-full h-full border-0 bg-transparent"
            />
          </div>
        )}
      </div>
    </main>
  );
}
