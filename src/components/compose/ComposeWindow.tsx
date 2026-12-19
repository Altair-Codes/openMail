import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  CheckCircle2,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { AI_COMPOSE_TONES } from '../../data/aiPresets';
import { isTauriEnvironment, mailApi } from '../../services/mailApi';
import { applyThemeClass } from '../../stores/useMailStore';
import type {
  AccountSummary,
  AiComposeTone,
  AppSettings,
  ComposeAttachmentInput,
} from '../../types/mail';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function splitRecipients(raw: string): string[] {
  return raw
    .split(/[,;，；\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.includes('@'));
}

export function ComposeWindow() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const mode = (params.get('mode') || 'new') as 'new' | 'reply' | 'replyAll' | 'forward';
  const replyToId = params.get('replyToId');
  const initialAccountId = params.get('accountId');

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [senderId, setSenderId] = useState<string>('');
  const [toRaw, setToRaw] = useState('');
  const [ccRaw, setCcRaw] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [signature, setSignature] = useState('');
  const [quotedHtml, setQuotedHtml] = useState('');
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ComposeAttachmentInput[]>([]);
  const [sending, setSending] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // AI Compose assistant states
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiProviderId, setAiProviderId] = useState<string>('');
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiTone, setAiTone] = useState<AiComposeTone>('formal');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [prevDraftBeforeAi, setPrevDraftBeforeAi] = useState<{
    subject: string;
    body: string;
  } | null>(null);

  useEffect(() => {
    void (async () => {
      const s = await mailApi.getSettings();
      applyThemeClass(s.theme);
      setSettings(s);
      const configuredAi = s.aiProviders.filter((p) => p.apiKeyConfigured);
      const preferredAi =
        configuredAi.find((p) => p.id === s.activeAiProviderId) ?? configuredAi[0] ?? null;
      if (preferredAi) {
        setAiProviderId(preferredAi.id);
      }

      const list = await mailApi.accountsList(s.demoMode);
      setAccounts(list);

      let chosen =
        list.find((a) => a.id === initialAccountId) ??
        (s.defaultSendAccountId
          ? list.find((a) => a.id === s.defaultSendAccountId)
          : undefined) ??
        list[0] ??
        null;

      if (replyToId) {
        try {
          const orig = await mailApi.messageGetDetail(replyToId, s.demoMode);
          const origAccount = list.find((a) => a.id === orig.accountId);
          if (origAccount) chosen = origAccount;
          setInReplyTo(orig.messageId ?? null);

          if (mode === 'reply') {
            setToRaw(orig.senderEmail);
            setSubject(orig.subject.startsWith('Re:') ? orig.subject : `Re: ${orig.subject}`);
          } else if (mode === 'replyAll') {
            const allTargets = new Set<string>([
              orig.senderEmail,
              ...orig.recipients.map((r) => r.email).filter((e) => e !== origAccount?.email),
            ]);
            setToRaw(Array.from(allTargets).join(', '));
            setSubject(orig.subject.startsWith('Re:') ? orig.subject : `Re: ${orig.subject}`);
          } else if (mode === 'forward') {
            setSubject(orig.subject.startsWith('Fwd:') ? orig.subject : `Fwd: ${orig.subject}`);
          }

          setQuotedHtml(
            `<br/><blockquote style="border-left:2px solid #cbd5e1;padding-left:12px;color:#64748b;margin-top:16px;"><div>${escapeHtml(orig.senderName || orig.senderEmail)} 写道：</div>${orig.bodyHtml || `<pre>${escapeHtml(orig.bodyText)}</pre>`}</blockquote>`,
          );
        } catch {
          // ignore if original message unavailable
        }
      }

      if (chosen) {
        setSenderId(chosen.id);
        setSignature(chosen.signature);
      }
    })();
  }, [initialAccountId, mode, replyToId]);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === senderId) ?? null,
    [accounts, senderId],
  );

  const accountsRef = useRef<AccountSummary[]>(accounts);
  useLayoutEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  const switchSenderAccount = useCallback((account: AccountSummary) => {
    setSenderId(account.id);
    setSignature(account.signature);
    setStatusBanner(`已切换发件账号：${account.displayName} <${account.email}>`);
  }, []);

  // Live sync when accounts are reordered in main window (updates dropdown & Alt+1~9 slots)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isTauriEnvironment()) {
      void listen<string[]>('mail:accounts_reordered', (e) => {
        const rank = new Map(e.payload.map((id, i) => [id, i]));
        setAccounts((prev) =>
          [...prev].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999)),
        );
      }).then((fn) => {
        unlisten = fn;
      });
    }

    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel('openmail-sync');
      ch.onmessage = (ev) => {
        if (ev.data?.type === 'accounts_reordered' && Array.isArray(ev.data.orderedIds)) {
          const rank = new Map((ev.data.orderedIds as string[]).map((id, i) => [id, i]));
          setAccounts((prev) =>
            [...prev].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999)),
          );
        }
      };
    }

    return () => {
      unlisten?.();
      ch?.close();
    };
  }, []);

  // Global Alt+1~9 shortcut (Option+1~9 on macOS via e.code)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const match = /^Digit([1-9])$/.exec(e.code);
      if (!match) return;
      const idx = Number.parseInt(match[1], 10) - 1;
      const target = accountsRef.current[idx];
      if (target) {
        e.preventDefault();
        switchSenderAccount(target);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [switchSenderAccount]);

  const handleAttachFiles = (files: FileList | null) => {
    if (!files) return;
    const next: ComposeAttachmentInput[] = Array.from(files).map((f) => ({
      filename: f.name,
      mimeType: f.type || 'application/octet-stream',
      // In Tauri desktop drag/picker real paths use dialog plugin or File bytes;
      // File object path property is populated in desktop webviews when available
      path: (f as unknown as { path?: string }).path ?? f.name,
      sizeBytes: f.size,
    }));
    setAttachments((prev) => [...prev, ...next]);
  };

  const configuredAiProviders = useMemo(
    () => (settings?.aiProviders ?? []).filter((p) => p.apiKeyConfigured),
    [settings?.aiProviders],
  );

  const activeAiProvider = useMemo(
    () =>
      configuredAiProviders.find((p) => p.id === aiProviderId) ??
      configuredAiProviders.find((p) => p.id === settings?.activeAiProviderId) ??
      configuredAiProviders[0] ??
      null,
    [configuredAiProviders, aiProviderId, settings?.activeAiProviderId],
  );

  const handleAiGenerate = async () => {
    if (!activeAiProvider) return;
    setAiError(null);
    setAiGenerating(true);
    try {
      const draft = await mailApi.aiComposeDraft({
        providerId: activeAiProvider.id,
        prompt: aiPrompt.trim(),
        tone: aiTone,
        currentSubject: subject.trim() || null,
        currentBody: body.trim() || null,
        replyToId,
        recipientHint: toRaw.trim() || null,
      });
      setPrevDraftBeforeAi({ subject, body });
      setSubject(draft.subject);
      setBody(draft.body);
      setStatusBanner(`已由 ${draft.providerName} (${draft.model}) 生成规范邮件内容`);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiGenerating(false);
    }
  };

  const handleUndoAi = () => {
    if (!prevDraftBeforeAi) return;
    setSubject(prevDraftBeforeAi.subject);
    setBody(prevDraftBeforeAi.body);
    setPrevDraftBeforeAi(null);
    setStatusBanner('已撤销 AI 生成，恢复原有草稿');
  };

  const handleSend = async () => {
    if (!selectedAccount || !settings) return;
    const to = splitRecipients(toRaw);
    const cc = splitRecipients(ccRaw);
    if (to.length === 0) {
      setStatusBanner('请填写至少一个有效的收件人邮箱地址');
      return;
    }
    setSending(true);
    try {
      const bodyHtml = `<div style="font-family:-apple-system,sans-serif;line-height:1.65;">${escapeHtml(body).replace(/\n/g, '<br/>')}${
        signature.trim()
          ? `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;color:#64748b;font-size:13px;">${escapeHtml(signature).replace(/\n/g, '<br/>')}</div>`
          : ''
      }${quotedHtml}</div>`;

      await mailApi.outboxEnqueue(
        {
          accountId: selectedAccount.id,
          to,
          cc,
          subject: subject.trim() || '(无主题)',
          bodyHtml,
          attachments,
          inReplyTo,
        },
        settings.demoMode,
      );

      setStatusBanner('已加入异步发信队列并投递完成');
      setTimeout(() => {
        if (isTauriEnvironment()) {
          void getCurrentWindow().close();
        } else {
          window.close();
        }
      }, 650);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : String(err));
      setSending(false);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 select-none">
      {/* Top Compose Toolbar */}
      <header
        data-tauri-drag-region
        className="h-12 shrink-0 flex items-center justify-between px-4 border-b border-black/8 dark:border-white/10 bg-zinc-50/90 dark:bg-zinc-900/90 backdrop-blur-md"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={sending || !selectedAccount}
            onClick={() => void handleSend()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white text-xs font-medium shadow-xs transition cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sending ? '投递中...' : '发送'}</span>
          </button>

          <label className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
            <Paperclip className="w-3.5 h-3.5" />
            <span>添加附件</span>
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleAttachFiles(e.target.files)}
            />
          </label>

          <button
            type="button"
            onClick={() => {
              setAiPanelOpen((v) => !v);
              setAiError(null);
            }}
            aria-expanded={aiPanelOpen}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition cursor-pointer ${
              aiPanelOpen
                ? 'bg-[#007aff]/12 border-[#007aff]/35 text-[#007aff] dark:text-sky-300'
                : 'border-black/10 dark:border-white/12 text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/8'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#007aff]" />
            <span>AI 帮写</span>
          </button>

          {prevDraftBeforeAi && (
            <button
              type="button"
              onClick={handleUndoAi}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-zinc-600 dark:text-zinc-300 hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>撤销 AI 生成</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
          <Sparkles className="w-3.5 h-3.5 text-[#007aff]" />
          <span>快捷键 Alt+1~9 快速切换发件账号与签名</span>
        </div>
      </header>

      {/* AI Compose Assistant Panel */}
      {aiPanelOpen && (
        <div className="px-4 py-3 border-b border-[#007aff]/20 bg-[#007aff]/[0.04] dark:bg-[#007aff]/[0.09] space-y-2.5 text-xs">
          {!activeAiProvider ? (
            <div className="flex items-center justify-between gap-2 text-zinc-600 dark:text-zinc-300">
              <span>
                尚未配置 AI 厂商 API Key。请在主窗口「设置 → AI 助手」添加 DeepSeek、Kimi、智谱 GLM 或 MiniMax 等厂商后使用 AI 帮写。
              </span>
              <button
                type="button"
                onClick={() => setAiPanelOpen(false)}
                className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                收起
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Sparkles className="w-3.5 h-3.5 text-[#007aff]" />
                  <span className="font-medium text-zinc-800 dark:text-zinc-100">AI 邮件助手</span>
                  {AI_COMPOSE_TONES.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setAiTone(t.id)}
                      className={`px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                        aiTone === t.id
                          ? 'bg-[#007aff] text-white border-transparent'
                          : 'bg-white dark:bg-zinc-900 border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff]/50'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <select
                  aria-label="选择 AI 模型厂商"
                  value={activeAiProvider.id}
                  onChange={(e) => setAiProviderId(e.target.value)}
                  className="h-7 px-2 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900 text-[11px]"
                >
                  {configuredAiProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.model})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="AI 写作主题与要求"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleAiGenerate();
                    }
                  }}
                  placeholder={
                    aiTone === 'polish'
                      ? '可选：补充润色要求，如“更礼貌一些、突出截止日期”'
                      : '输入想写的主题或要点，例如：跟进下周三项目评审会议时间与议程...'
                  }
                  className="flex-1 h-8 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900 focus:outline-none focus:border-[#007aff]"
                />
                <button
                  type="button"
                  disabled={aiGenerating}
                  onClick={() => void handleAiGenerate()}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white font-medium shrink-0 cursor-pointer"
                >
                  {aiGenerating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {aiGenerating ? '生成中...' : prevDraftBeforeAi ? '重新生成' : '生成规范邮件'}
                  </span>
                </button>
              </div>

              {aiError && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400">{aiError}</div>
              )}
            </>
          )}
        </div>
      )}

      {/* Sender Bar + Shortcut Chips */}
      <div className="px-4 py-2.5 border-b border-black/6 dark:border-white/8 bg-zinc-50/50 dark:bg-zinc-900/40 space-y-2">
        <div className="flex items-center gap-3">
          <span className="text-xs text-zinc-500 w-12 shrink-0">发件人</span>
          <div className="flex-1 flex items-center gap-2 min-w-0">
            {selectedAccount && (
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: selectedAccount.colorHex }}
              />
            )}
            <select
              aria-label="发件账号"
              value={senderId}
              disabled={accounts.length === 0}
              onChange={(e) => {
                const found = accounts.find((a) => a.id === e.target.value);
                if (found) switchSenderAccount(found);
              }}
              className="flex-1 h-8 px-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 text-xs font-medium focus:outline-none focus:border-[#007aff]"
            >
              {accounts.length === 0 ? (
                <option value="">尚未绑定发件邮箱，请先在主窗口添加账号</option>
              ) : (
                accounts.map((acc, idx) => (
                  <option key={acc.id} value={acc.id}>
                    [{idx < 9 ? `Alt+${idx + 1}` : idx + 1}]
                    {settings?.defaultSendAccountId === acc.id ? ' [默认]' : ''} {acc.displayName} &lt;{acc.email}&gt; (
                    {acc.smtpHost}:{acc.smtpPort})
                  </option>
                ))
              )}
            </select>

            {selectedAccount && (
              <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-black/5 dark:bg-white/8 text-zinc-600 dark:text-zinc-300">
                <Shield className="w-3 h-3 text-emerald-500" />
                {selectedAccount.autoAppendSent ? '发后自动补写已发送' : '服务端自动归档'}
                {selectedAccount.proxyUrl ? ` · 代理通道` : ' · 直连'}
              </span>
            )}
          </div>
        </div>

        {/* Quick 1-9 switcher pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pl-15 pb-0.5">
          {accounts.slice(0, 9).map((acc, idx) => {
            const active = acc.id === senderId;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => switchSenderAccount(acc)}
                className={`shrink-0 flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${
                  active
                    ? 'bg-[#007aff] text-white border-transparent'
                    : 'bg-white dark:bg-zinc-900 border-black/10 dark:border-white/10 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff]/50'
                }`}
              >
                <span className="font-mono opacity-75">Alt+{idx + 1}</span>
                <span className="truncate max-w-[110px]">{acc.displayName}</span>
                {settings?.defaultSendAccountId === acc.id && (
                  <span
                    className={`px-1 rounded text-[9.5px] leading-tight ${
                      active
                        ? 'bg-white/25 text-white'
                        : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    默认
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Recipients & Subject */}
      <div className="px-4 divide-y divide-black/6 dark:divide-white/8 text-xs">
        <div className="flex items-center gap-3 py-2">
          <span className="text-zinc-500 w-12 shrink-0">收件人</span>
          <input
            type="text"
            value={toRaw}
            onChange={(e) => setToRaw(e.target.value)}
            placeholder="输入邮箱地址，多个地址用逗号分隔"
            className="flex-1 bg-transparent focus:outline-none text-zinc-900 dark:text-zinc-100"
          />
          {!showCc && (
            <button
              type="button"
              onClick={() => setShowCc(true)}
              className="text-zinc-400 hover:text-[#007aff] cursor-pointer"
            >
              抄送
            </button>
          )}
        </div>

        {showCc && (
          <div className="flex items-center gap-3 py-2">
            <span className="text-zinc-500 w-12 shrink-0">抄送</span>
            <input
              type="text"
              value={ccRaw}
              onChange={(e) => setCcRaw(e.target.value)}
              placeholder="抄送邮箱（可选）"
              className="flex-1 bg-transparent focus:outline-none text-zinc-900 dark:text-zinc-100"
            />
          </div>
        )}

        <div className="flex items-center gap-3 py-2">
          <span className="text-zinc-500 w-12 shrink-0">主题</span>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="输入邮件主题..."
            className="flex-1 bg-transparent focus:outline-none font-medium text-zinc-900 dark:text-zinc-100"
          />
        </div>
      </div>

      {/* Attachment pills */}
      {attachments.length > 0 && (
        <div className="px-4 py-2 border-t border-black/6 dark:border-white/8 flex flex-wrap gap-1.5 bg-zinc-50/40 dark:bg-zinc-900/30">
          {attachments.map((att, idx) => (
            <span
              key={`${att.filename}-${idx}`}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-black/5 dark:bg-white/10 text-[11px]"
            >
              <Paperclip className="w-3 h-3 text-zinc-400" />
              <span>{att.filename}</span>
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                className="hover:text-rose-500 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Body + Dynamic Account Signature */}
      <div className="flex-1 flex flex-col min-h-0 p-4 border-t border-black/6 dark:border-white/8 gap-3 overflow-y-auto mac-scrollbar">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="在这里输入正文内容..."
          className="flex-1 min-h-[200px] w-full resize-none bg-transparent text-sm leading-relaxed focus:outline-none select-text"
        />

        <div className="rounded-xl border border-black/8 dark:border-white/10 bg-zinc-50/80 dark:bg-zinc-900/70 p-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
            <span>自动联动签名档（随发件账号切换实时更新）</span>
            {selectedAccount && (
              <span className="font-mono">{selectedAccount.email}</span>
            )}
          </div>
          <textarea
            aria-label="签名档"
            value={signature}
            onChange={(e) => setSignature(e.target.value)}
            rows={3}
            className="w-full resize-none bg-transparent text-xs text-zinc-700 dark:text-zinc-300 focus:outline-none select-text"
          />
        </div>
      </div>

      {/* Status Toast */}
      {statusBanner && (
        <div className="px-4 py-2 border-t border-black/8 dark:border-white/10 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{statusBanner}</span>
        </div>
      )}
    </div>
  );
}
