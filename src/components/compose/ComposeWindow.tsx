import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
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
  OutboxDeliveryEventPayload,
  SavedContact,
} from '../../types/mail';
import {
  EMAIL_ADDRESS_RE,
  RecipientChipsInput,
  type RecipientSuggestion,
  splitAddressTokens,
} from './RecipientChipsInput';

const ENTER_CONFIRM_SEND_KEY = 'openmail.composeEnterSend.v1';

function loadEnterConfirmSend(): boolean {
  try {
    const raw = localStorage.getItem(ENTER_CONFIRM_SEND_KEY);
    if (raw === null) return true;
    return raw !== 'false';
  } catch {
    return true;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function providerBadgeMeta(provider: string): { label: string; cls: string } {
  switch (provider) {
    case 'gmail':
      return {
        label: 'Gmail',
        cls: 'bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/25',
      };
    case 'netease163':
      return {
        label: '163',
        cls: 'bg-red-500/12 text-red-600 dark:text-red-300 border-red-500/25',
      };
    case 'qq':
      return {
        label: 'QQ',
        cls: 'bg-sky-500/12 text-sky-600 dark:text-sky-300 border-sky-500/25',
      };
    case 'icloud':
      return {
        label: 'iCloud',
        cls: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border-indigo-500/25',
      };
    default:
      return {
        label: 'IMAP',
        cls: 'bg-zinc-500/12 text-zinc-600 dark:text-zinc-300 border-zinc-500/25',
      };
  }
}

function formatAccountPrimaryLabel(acc: AccountSummary): { primary: string; secondary: string | null } {
  const dn = acc.displayName.trim();
  const em = acc.email.trim();
  if (!dn || dn.toLowerCase() === em.toLowerCase()) {
    return { primary: em, secondary: null };
  }
  return { primary: dn, secondary: em };
}

function dedupeAddresses(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export function ComposeWindow() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const mode = (params.get('mode') || 'new') as 'new' | 'reply' | 'replyAll' | 'forward';
  const replyToId = params.get('replyToId');
  const initialAccountId = params.get('accountId');

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [savedContacts, setSavedContacts] = useState<SavedContact[]>([]);
  const [senderId, setSenderId] = useState<string>('');
  const [senderMenuOpen, setSenderMenuOpen] = useState(false);
  const [senderHighlightIdx, setSenderHighlightIdx] = useState(0);
  const [toRecipients, setToRecipients] = useState<string[]>([]);
  const [toDraft, setToDraft] = useState('');
  const [ccRecipients, setCcRecipients] = useState<string[]>([]);
  const [ccDraft, setCcDraft] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [signature, setSignature] = useState('');
  const [quotedHtml, setQuotedHtml] = useState('');
  const [inReplyTo, setInReplyTo] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ComposeAttachmentInput[]>([]);
  const [sending, setSending] = useState(false);
  const [confirmSendOpen, setConfirmSendOpen] = useState(false);
  const [enterToConfirmSend, setEnterToConfirmSend] = useState<boolean>(loadEnterConfirmSend);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'ok' | 'err'>('ok');
  const sendingRef = useRef(false);
  const senderOptionRefs = useRef<(HTMLButtonElement | null)[]>([]);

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

      const [list, contacts] = await Promise.all([
        mailApi.accountsList(s.demoMode),
        mailApi.contactsList(s.demoMode).catch(() => [] as SavedContact[]),
      ]);
      setAccounts(list);
      setSavedContacts(contacts);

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
            setToRecipients([orig.senderEmail]);
            setSubject(orig.subject.startsWith('Re:') ? orig.subject : `Re: ${orig.subject}`);
          } else if (mode === 'replyAll') {
            const allTargets = dedupeAddresses([
              orig.senderEmail,
              ...orig.recipients.map((r) => r.email).filter((e) => e !== origAccount?.email),
            ]);
            setToRecipients(allTargets);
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
  const selectedAccountIdx = useMemo(
    () => accounts.findIndex((a) => a.id === senderId),
    [accounts, senderId],
  );

  const accountsRef = useRef<AccountSummary[]>(accounts);
  useLayoutEffect(() => {
    accountsRef.current = accounts;
  }, [accounts]);

  const switchSenderAccount = useCallback((account: AccountSummary) => {
    setSenderId(account.id);
    setSignature(account.signature);
    setSenderMenuOpen(false);
    const label = formatAccountPrimaryLabel(account).primary;
    setStatusBanner(`已切换发件账号：${label}`);
  }, []);

  const recipientSuggestions = useMemo<RecipientSuggestion[]>(() => {
    const ownEmails = new Set(accounts.map((a) => a.email.trim().toLowerCase()));
    const accountItems: RecipientSuggestion[] = accounts.map((a) => ({
      email: a.email,
      displayName: a.displayName,
      colorHex: a.colorHex,
      source: 'account',
    }));
    const contactItems: RecipientSuggestion[] = savedContacts
      .filter((c) => !ownEmails.has(c.email.trim().toLowerCase()))
      .map((c) => ({
        email: c.email,
        displayName: c.displayName,
        colorHex: '#10b981',
        source: 'contact',
      }));
    return [...accountItems, ...contactItems];
  }, [accounts, savedContacts]);

  const handleDeleteSavedContact = useCallback(
    (email: string) => {
      const target = email.trim().toLowerCase();
      setSavedContacts((prev) => prev.filter((c) => c.email.trim().toLowerCase() !== target));
      if (settings) {
        void mailApi.contactsDelete(email, settings.demoMode).catch(() => undefined);
      }
      setStatusBanner(`已移除常用联系人：${email}`);
    },
    [settings],
  );

  const openSenderMenu = useCallback(() => {
    setSenderHighlightIdx(selectedAccountIdx >= 0 ? selectedAccountIdx : 0);
    setSenderMenuOpen(true);
  }, [selectedAccountIdx]);

  useEffect(() => {
    if (!senderMenuOpen) return;
    senderOptionRefs.current[senderHighlightIdx]?.scrollIntoView?.({ block: 'nearest' });
  }, [senderMenuOpen, senderHighlightIdx]);

  useEffect(() => {
    if (!senderMenuOpen) return;
    const close = () => setSenderMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (accounts.length === 0) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        setSenderHighlightIdx((prev) => (prev + 1) % accounts.length);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        setSenderHighlightIdx((prev) => (prev - 1 + accounts.length) % accounts.length);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const picked = accounts[senderHighlightIdx];
        if (picked) switchSenderAccount(picked);
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [senderMenuOpen, accounts, senderHighlightIdx, switchSenderAccount]);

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
        recipientHint:
          dedupeAddresses([...toRecipients, ...splitAddressTokens(toDraft)]).join(', ') || null,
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

  const requestSendConfirmation = useCallback(() => {
    if (sendingRef.current || !selectedAccount || !settings) return;
    const to = dedupeAddresses([...toRecipients, ...splitAddressTokens(toDraft)]);
    const cc = dedupeAddresses([...ccRecipients, ...splitAddressTokens(ccDraft)]);
    setToRecipients(to);
    setToDraft('');
    setCcRecipients(cc);
    setCcDraft('');

    if (to.length === 0) {
      setStatusTone('err');
      setStatusBanner('请填写至少一个有效的收件人邮箱地址');
      return;
    }
    const invalidAddr = [...to, ...cc].find((addr) => !EMAIL_ADDRESS_RE.test(addr));
    if (invalidAddr) {
      setStatusTone('err');
      setStatusBanner(`收件人邮箱格式无效：${invalidAddr}`);
      return;
    }
    setStatusBanner(null);
    setStatusTone('info');
    setConfirmSendOpen(true);
  }, [ccDraft, ccRecipients, selectedAccount, settings, toDraft, toRecipients]);

  const handleConfirmSend = useCallback(async () => {
    if (sendingRef.current || !selectedAccount || !settings) return;
    const to = dedupeAddresses([...toRecipients, ...splitAddressTokens(toDraft)]);
    const cc = dedupeAddresses([...ccRecipients, ...splitAddressTokens(ccDraft)]);
    if (to.length === 0) {
      setConfirmSendOpen(false);
      setStatusTone('err');
      setStatusBanner('请填写至少一个有效的收件人邮箱地址');
      return;
    }
    const invalidAddr = [...to, ...cc].find((addr) => !EMAIL_ADDRESS_RE.test(addr));
    if (invalidAddr) {
      setConfirmSendOpen(false);
      setStatusTone('err');
      setStatusBanner(`收件人邮箱格式无效：${invalidAddr}`);
      return;
    }

    sendingRef.current = true;
    setConfirmSendOpen(false);
    setSending(true);
    setStatusTone('info');
    setStatusBanner('正在连接发件服务器投递...');

    let unlistenDelivery: (() => void) | undefined;
    const deliveryHolder: { resolve: (p: OutboxDeliveryEventPayload | null) => void } = {
      resolve: () => {},
    };
    let bufferedOutboxId: string | null = null;
    const bufferedEvents: OutboxDeliveryEventPayload[] = [];
    const deliveryPromise = new Promise<OutboxDeliveryEventPayload | null>((resolve) => {
      let settled = false;
      const done = (val: OutboxDeliveryEventPayload | null) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      deliveryHolder.resolve = done;
      window.setTimeout(() => done(null), 9500);
    });

    try {
      if (isTauriEnvironment()) {
        unlistenDelivery = await listen<OutboxDeliveryEventPayload>(
          'outbox:delivery_result',
          (ev) => {
            if (!bufferedOutboxId) {
              bufferedEvents.push(ev.payload);
              return;
            }
            if (ev.payload.outboxId === bufferedOutboxId) {
              deliveryHolder.resolve(ev.payload);
            }
          },
        );
      }

      const bodyHtml = `<div style="font-family:-apple-system,sans-serif;line-height:1.65;">${escapeHtml(body).replace(/\n/g, '<br/>')}${
        signature.trim()
          ? `<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;color:#64748b;font-size:13px;">${escapeHtml(signature).replace(/\n/g, '<br/>')}</div>`
          : ''
      }${quotedHtml}</div>`;

      const enqueuedId = await mailApi.outboxEnqueue(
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
      bufferedOutboxId = enqueuedId;

      // Refresh contacts cache so newly sent external recipients are available immediately
      const refreshedContacts = await mailApi
        .contactsList(settings.demoMode)
        .catch(() => null);
      if (refreshedContacts) {
        setSavedContacts(refreshedContacts);
      }

      if (!isTauriEnvironment()) {
        setStatusTone('ok');
        setStatusBanner('邮件已发送成功！');
        setTimeout(() => window.close(), 650);
        return;
      }

      const matchedBuffered = bufferedEvents.find((ev) => ev.outboxId === enqueuedId);
      const result = matchedBuffered ?? (await deliveryPromise);

      if (result?.status === 'failed') {
        setStatusTone('err');
        setStatusBanner(
          `发送失败：${result.error ?? '网络异常'}（已保留在主窗口「发件箱」，切换代理节点或发件账号后可重试）`,
        );
        sendingRef.current = false;
        setSending(false);
        return;
      }

      if (result?.status === 'sent') {
        setStatusTone('ok');
        setStatusBanner('邮件已发送成功！');
      } else {
        setStatusTone('info');
        setStatusBanner('已加入「发件箱」继续后台投递，可在主窗口左侧「发件箱」查看进度');
      }

      setTimeout(() => {
        void getCurrentWindow().close();
      }, 650);
    } catch (err) {
      setStatusTone('err');
      setStatusBanner(err instanceof Error ? err.message : String(err));
      sendingRef.current = false;
      setSending(false);
    } finally {
      unlistenDelivery?.();
    }
  }, [
    attachments,
    body,
    ccDraft,
    ccRecipients,
    inReplyTo,
    quotedHtml,
    selectedAccount,
    settings,
    signature,
    subject,
    toDraft,
    toRecipients,
  ]);

  useEffect(() => {
    if (!confirmSendOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setConfirmSendOpen(false);
        return;
      }
      if (e.key === 'Enter' && !e.repeat) {
        e.preventDefault();
        void handleConfirmSend();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmSendOpen, handleConfirmSend]);

  const toggleEnterToConfirmSend = (checked: boolean) => {
    setEnterToConfirmSend(checked);
    try {
      localStorage.setItem(ENTER_CONFIRM_SEND_KEY, String(checked));
    } catch {
      // ignore storage errors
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

      {/* Clear Sender Selector Dropdown (replaces horizontal scroll chips & duplicate email text) */}
      <div className="px-4 py-2.5 border-b border-black/6 dark:border-white/8 bg-zinc-50/50 dark:bg-zinc-900/40">
        <div className="flex items-center gap-3">
          <span className="text-xs text-zinc-500 w-12 shrink-0">发件人</span>
          <div className="relative flex-1 min-w-0">
            <button
              type="button"
              aria-label="发件账号"
              aria-expanded={senderMenuOpen}
              aria-haspopup="listbox"
              data-account-id={senderId}
              disabled={accounts.length === 0}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                if (senderMenuOpen) {
                  setSenderMenuOpen(false);
                } else {
                  openSenderMenu();
                }
              }}
              onKeyDown={(e) => {
                if (accounts.length === 0) return;
                if (!senderMenuOpen) {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    openSenderMenu();
                  }
                }
              }}
              className="w-full h-9 px-3 rounded-xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 hover:border-[#007aff]/50 flex items-center justify-between gap-2 text-xs transition cursor-pointer disabled:opacity-50"
            >
              {selectedAccount ? (
                (() => {
                  const badge = providerBadgeMeta(selectedAccount.provider);
                  const { primary, secondary } = formatAccountPrimaryLabel(selectedAccount);
                  return (
                    <span className="flex items-center gap-2 min-w-0 flex-1">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: selectedAccount.colorHex }}
                      />
                      <span
                        className={`px-1.5 py-0.2 rounded text-[10px] font-semibold border shrink-0 ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                        {primary}
                      </span>
                      {secondary && (
                        <span className="text-zinc-400 dark:text-zinc-500 truncate hidden sm:inline">
                          {secondary}
                        </span>
                      )}
                      {selectedAccountIdx >= 0 && selectedAccountIdx < 9 && (
                        <span className="px-1.5 py-0.2 rounded bg-black/6 dark:bg-white/10 font-mono text-[10px] text-zinc-500 dark:text-zinc-300 shrink-0">
                          Alt+{selectedAccountIdx + 1}
                        </span>
                      )}
                      {settings?.defaultSendAccountId === selectedAccount.id && (
                        <span className="px-1.5 py-0.2 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                          默认
                        </span>
                      )}
                    </span>
                  );
                })()
              ) : (
                <span className="text-zinc-400 truncate">
                  尚未绑定发件邮箱，请先在主窗口添加账号
                </span>
              )}

              <span className="flex items-center gap-2 shrink-0">
                {selectedAccount && (
                  <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] bg-black/5 dark:bg-white/8 text-zinc-500 dark:text-zinc-300">
                    <Shield className="w-3 h-3 text-emerald-500" />
                    {selectedAccount.autoAppendSent ? '自动补写已发送' : '服务端归档'}
                    {selectedAccount.proxyUrl ? ' · 代理' : ' · 直连'}
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 text-zinc-400 transition-transform ${
                    senderMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </span>
            </button>

            {senderMenuOpen && accounts.length > 0 && (
              <div
                role="listbox"
                aria-label="选择发件账号列表"
                onPointerDown={(e) => e.stopPropagation()}
                className="absolute left-0 right-0 top-full mt-1.5 z-50 max-h-72 overflow-y-auto mac-scrollbar py-1.5 rounded-xl bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl border border-black/10 dark:border-white/12 shadow-2xl text-xs"
              >
                {accounts.map((acc, idx) => {
                  const isCurrent = acc.id === senderId;
                  const isHighlighted = idx === senderHighlightIdx;
                  const badge = providerBadgeMeta(acc.provider);
                  const { primary, secondary } = formatAccountPrimaryLabel(acc);
                  return (
                    <button
                      key={acc.id}
                      ref={(el) => {
                        senderOptionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      onMouseEnter={() => setSenderHighlightIdx(idx)}
                      onClick={() => switchSenderAccount(acc)}
                      className={`w-full px-3 py-2 flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                        isHighlighted
                          ? 'bg-[#007aff] text-white'
                          : 'text-zinc-800 dark:text-zinc-100'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: acc.colorHex }}
                      />
                      <span
                        className={`w-10 font-mono text-[10.5px] shrink-0 ${
                          isHighlighted ? 'text-white/80' : 'text-zinc-400'
                        }`}
                      >
                        {idx < 9 ? `Alt+${idx + 1}` : `#${idx + 1}`}
                      </span>
                      <span
                        className={`px-1.5 py-0.2 rounded text-[10px] font-semibold border shrink-0 ${
                          isHighlighted ? 'bg-white/20 text-white border-white/30' : badge.cls
                        }`}
                      >
                        {badge.label}
                      </span>
                      <span className="flex-1 min-w-0 truncate">
                        <span className="font-medium">{primary}</span>
                        {secondary && (
                          <span
                            className={`ml-1.5 text-[11px] ${
                              isHighlighted ? 'text-white/80' : 'text-zinc-400 dark:text-zinc-500'
                            }`}
                          >
                            {secondary}
                          </span>
                        )}
                      </span>
                      {settings?.defaultSendAccountId === acc.id && (
                        <span
                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-medium shrink-0 ${
                            isHighlighted
                              ? 'bg-white/25 text-white'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          默认
                        </span>
                      )}
                      <span className="w-4 flex justify-center shrink-0">
                        {isCurrent && (
                          <Check
                            className={`w-3.5 h-3.5 ${
                              isHighlighted ? 'text-white' : 'text-[#007aff]'
                            }`}
                          />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Recipients & Subject */}
      <div className="px-4 divide-y divide-black/6 dark:divide-white/8 text-xs">
        <div className="flex items-start gap-3 py-2">
          <span className="text-zinc-500 w-12 shrink-0 pt-1.5">收件人</span>
          <RecipientChipsInput
            label="收件人邮箱"
            placeholder="输入邮箱地址后按回车确认（↓键展开账号与常用联系人）"
            recipients={toRecipients}
            draft={toDraft}
            suggestions={recipientSuggestions}
            onChangeRecipients={setToRecipients}
            onChangeDraft={setToDraft}
            onDeleteSuggestion={handleDeleteSavedContact}
            onEmptyEnter={() => {
              if (enterToConfirmSend) requestSendConfirmation();
            }}
          />
          {!showCc && (
            <button
              type="button"
              onClick={() => setShowCc(true)}
              className="text-zinc-400 hover:text-[#007aff] cursor-pointer pt-1.5 shrink-0"
            >
              抄送
            </button>
          )}
        </div>

        {showCc && (
          <div className="flex items-start gap-3 py-2">
            <span className="text-zinc-500 w-12 shrink-0 pt-1.5">抄送</span>
            <RecipientChipsInput
              label="抄送邮箱"
              placeholder="输入抄送邮箱后按回车确认（可选）"
              recipients={ccRecipients}
              draft={ccDraft}
              suggestions={recipientSuggestions}
              onChangeRecipients={setCcRecipients}
              onChangeDraft={setCcDraft}
              onDeleteSuggestion={handleDeleteSavedContact}
              onEmptyEnter={() => {
                if (enterToConfirmSend) requestSendConfirmation();
              }}
            />
          </div>
        )}

        <div className="flex items-center gap-3 py-2">
          <span className="text-zinc-500 w-12 shrink-0">主题</span>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.repeat) return;
              if (
                ((e.metaKey || e.ctrlKey) && e.key === 'Enter') ||
                (enterToConfirmSend &&
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey)
              ) {
                e.preventDefault();
                requestSendConfirmation();
              }
            }}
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
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.repeat) return;
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              requestSendConfirmation();
              return;
            }
            if (
              enterToConfirmSend &&
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.metaKey &&
              !e.ctrlKey &&
              !e.altKey
            ) {
              e.preventDefault();
              e.stopPropagation();
              requestSendConfirmation();
            }
          }}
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

      {/* Bottom Send Bar */}
      <footer className="px-4 py-2.5 shrink-0 border-t border-black/8 dark:border-white/10 bg-zinc-50/90 dark:bg-zinc-900/90 backdrop-blur-md flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400 min-w-0">
          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none shrink-0">
            <input
              type="checkbox"
              checked={enterToConfirmSend}
              onChange={(e) => toggleEnterToConfirmSend(e.target.checked)}
              className="rounded border-black/20 dark:border-white/20"
            />
            <span>Enter 发送确认（Shift+Enter 换行）</span>
          </label>
          <span className="hidden sm:inline truncate">
            收件人 {toRecipients.length}
            {ccRecipients.length > 0 ? ` · 抄送 ${ccRecipients.length}` : ''}
            {attachments.length > 0 ? ` · 附件 ${attachments.length}` : ''}
          </span>
        </div>

        <button
          type="button"
          data-testid="compose-send-btn"
          disabled={sending || !selectedAccount}
          onClick={requestSendConfirmation}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition cursor-pointer shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{sending ? '投递中...' : '发送'}</span>
        </button>
      </footer>

      {/* Status Toast */}
      {statusBanner && (
        <div
          data-testid="compose-status-banner"
          className={`px-4 py-2 border-t border-black/8 dark:border-white/10 text-xs flex items-center gap-2 ${
            statusTone === 'err'
              ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
              : statusTone === 'info'
                ? 'bg-[#007aff]/10 text-[#007aff] dark:text-sky-300'
                : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          {statusTone === 'err' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : statusTone === 'info' ? (
            <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span className="break-words">{statusBanner}</span>
        </div>
      )}

      {/* Send Confirmation Dialog */}
      {confirmSendOpen && selectedAccount && (
        <div
          data-testid="compose-send-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="确认发送邮件"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirmSendOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-xs p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden text-xs">
            <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Send className="w-4 h-4 text-[#007aff]" />
                <h3 className="text-sm font-semibold">确认发送邮件</h3>
              </div>
              <button
                type="button"
                aria-label="取消发送确认"
                onClick={() => setConfirmSendOpen(false)}
                className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-2.5 text-zinc-700 dark:text-zinc-200">
              <div className="flex items-start gap-2.5">
                <span className="w-12 text-zinc-400 shrink-0">发件人</span>
                <span className="font-medium break-all">
                  {selectedAccount.email}
                  <span
                    className={`ml-1.5 px-1.5 py-0.2 rounded text-[10px] font-semibold border ${providerBadgeMeta(selectedAccount.provider).cls}`}
                  >
                    {providerBadgeMeta(selectedAccount.provider).label}
                  </span>
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="w-12 text-zinc-400 shrink-0">收件人</span>
                <span className="break-all font-medium">{toRecipients.join(', ')}</span>
              </div>
              {ccRecipients.length > 0 && (
                <div className="flex items-start gap-2.5">
                  <span className="w-12 text-zinc-400 shrink-0">抄送</span>
                  <span className="break-all">{ccRecipients.join(', ')}</span>
                </div>
              )}
              <div className="flex items-start gap-2.5">
                <span className="w-12 text-zinc-400 shrink-0">主题</span>
                <span className="break-all font-medium">{subject.trim() || '(无主题)'}</span>
              </div>
              {attachments.length > 0 && (
                <div className="flex items-start gap-2.5">
                  <span className="w-12 text-zinc-400 shrink-0">附件</span>
                  <span>{attachments.length} 个文件</span>
                </div>
              )}
              <div className="pt-2 text-[11px] text-zinc-400">
                按 <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Enter</kbd> 立即发送 · 按{' '}
                <kbd className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 font-mono">Esc</kbd> 返回修改
              </div>
            </div>

            <div className="px-5 py-3 border-t border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/70 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmSendOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                返回修改
              </button>
              <button
                type="button"
                autoFocus
                data-testid="compose-confirm-send-btn"
                onClick={() => void handleConfirmSend()}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-semibold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>确认发送</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
