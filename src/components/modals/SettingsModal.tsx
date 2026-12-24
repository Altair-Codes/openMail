import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Key,
  Loader2,
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AI_PROVIDER_PRESETS } from '../../data/aiPresets';
import { PROVIDER_PRESETS } from '../../data/demoSeed';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type {
  AccountSummary,
  AiProviderId,
  AiTestResult,
  HealthReport,
  MailProvider,
  RemoteSyncTestResult,
} from '../../types/mail';
import { openExternalUrl, parseAccountDiagnosis } from '../../utils/accountDiagnostics';
import { AccountColorPicker } from '../common/AccountColorPicker';
import { AccountMigrationModal } from './AccountMigrationModal';

type SettingsTab = 'general' | 'accounts' | 'sync' | 'ai' | 'oauth';

interface SettingsModalProps {
  open: boolean;
  initialAccount: AccountSummary | null;
  initialTab?: SettingsTab;
  autoRunTest?: boolean;
  onClose: () => void;
  onOpenAddAccount?: () => void;
}

export function SettingsModal({
  open,
  initialAccount,
  initialTab,
  autoRunTest = false,
  onClose,
  onOpenAddAccount,
}: SettingsModalProps) {
  const {
    appVersion,
    updateStatus,
    availableUpdate,
    updateProgress,
    updateError,
    updateProxyUrl,
    settings,
    accounts,
    updateSettings,
    setThemeWithTransition,
    refreshData,
    showToast,
    setUpdateProxyUrl,
    checkForUpdate,
    installAvailableUpdate,
  } = useMailStore();

  const [tab, setTab] = useState<SettingsTab>(
    initialAccount ? 'accounts' : initialTab ?? 'general',
  );
  const [selectedAccId, setSelectedAccId] = useState<string>(
    initialAccount?.id ?? accounts[0]?.id ?? '',
  );

  // Full editable account form states
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [providerInput, setProviderInput] = useState<MailProvider>('netease163');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showFallbackAppPwd, setShowFallbackAppPwd] = useState(false);
  const [imapHostInput, setImapHostInput] = useState('');
  const [imapPortInput, setImapPortInput] = useState(993);
  const [smtpHostInput, setSmtpHostInput] = useState('');
  const [smtpPortInput, setSmtpPortInput] = useState(465);
  const [proxyInput, setProxyInput] = useState('');
  const [autoAppendSentInput, setAutoAppendSentInput] = useState(true);
  const [colorHexInput, setColorHexInput] = useState('#007aff');
  const [signatureInput, setSignatureInput] = useState('');

  const [healthReport, setHealthReport] = useState<HealthReport | null>(null);
  const [testing, setTesting] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [reauthorizing, setReauthorizing] = useState(false);
  const [accountErrorMsg, setAccountErrorMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showRawDiagnosis, setShowRawDiagnosis] = useState(false);

  const [gmailClientId, setGmailClientId] = useState('');
  const [gmailClientSecret, setGmailClientSecret] = useState('');

  // Remote WebDAV encrypted sync states
  const [syncEnabled, setSyncEnabled] = useState(false);
  const [syncServerUrl, setSyncServerUrl] = useState('');
  const [syncRemoteDir, setSyncRemoteDir] = useState('/openmail-sync');
  const [syncUsername, setSyncUsername] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [showSyncPassword, setShowSyncPassword] = useState(false);
  const [syncPassphrase, setSyncPassphrase] = useState('');
  const [showSyncPassphrase, setShowSyncPassphrase] = useState(false);
  const [syncProxyUrl, setSyncProxyUrl] = useState('');
  const [syncAutoPull, setSyncAutoPull] = useState(false);
  const [syncBusy, setSyncBusy] = useState<'test' | 'save' | 'push' | 'pull' | 'clear' | null>(null);
  const [syncTestResult, setSyncTestResult] = useState<RemoteSyncTestResult | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [syncGuideOpen, setSyncGuideOpen] = useState(false);
  const loadedSyncKeyRef = useRef<boolean>(false);
  const [detectedSystemProxy, setDetectedSystemProxy] = useState<string | null>(null);

  // AI provider management states
  const [selectedAiId, setSelectedAiId] = useState<AiProviderId>('deepseek');
  const [aiApiKeyInput, setAiApiKeyInput] = useState('');
  const [showAiApiKey, setShowAiApiKey] = useState(false);
  const [aiBaseUrlInput, setAiBaseUrlInput] = useState(AI_PROVIDER_PRESETS[0].defaultBaseUrl);
  const [aiModelInput, setAiModelInput] = useState(AI_PROVIDER_PRESETS[0].defaultModel);
  const [aiProxyInput, setAiProxyInput] = useState(
    AI_PROVIDER_PRESETS[0].recommendDirect ? 'direct' : '',
  );
  const [aiSaving, setAiSaving] = useState(false);
  const [aiTesting, setAiTesting] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiTestResult | null>(null);
  const [aiErrorMsg, setAiErrorMsg] = useState<string | null>(null);
  const loadedAiKeyRef = useRef<string | null>(null);

  // Vault PIN / password unlock states for viewing stored app passwords
  const [unlockPanelOpen, setUnlockPanelOpen] = useState(false);
  const [unlockPinInput, setUnlockPinInput] = useState('');
  const [unlockPinConfirm, setUnlockPinConfirm] = useState('');
  const [unlockLoading, setUnlockLoading] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [revealSecondsLeft, setRevealSecondsLeft] = useState(0);

  // Global security lock management card states
  const [pinMgrMode, setPinMgrMode] = useState<'idle' | 'set' | 'change' | 'clear'>('idle');
  const [pinMgrCurrent, setPinMgrCurrent] = useState('');
  const [pinMgrNew, setPinMgrNew] = useState('');
  const [pinMgrConfirm, setPinMgrConfirm] = useState('');
  const [pinMgrBusy, setPinMgrBusy] = useState(false);
  const [pinMgrError, setPinMgrError] = useState<string | null>(null);

  const [migrationOpen, setMigrationOpen] = useState(false);
  const [migrationMode, setMigrationMode] = useState<'export' | 'import'>('export');

  const resetRevealState = useCallback(() => {
    setUnlockPanelOpen(false);
    setUnlockPinInput('');
    setUnlockPinConfirm('');
    setUnlockLoading(false);
    setUnlockError(null);
    setRevealedPassword(null);
    setRevealSecondsLeft(0);
  }, []);

  const resetPinMgrState = useCallback(() => {
    setPinMgrMode('idle');
    setPinMgrCurrent('');
    setPinMgrNew('');
    setPinMgrConfirm('');
    setPinMgrBusy(false);
    setPinMgrError(null);
  }, []);

  useEffect(() => {
    if (revealedPassword === null) return;
    if (revealSecondsLeft <= 0) {
      setRevealedPassword(null);
      setRevealSecondsLeft(0);
      return;
    }
    const timer = window.setTimeout(() => {
      setRevealSecondsLeft((prev) => prev - 1);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [revealedPassword, revealSecondsLeft]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void mailApi.systemProxyDetect().then((res) => {
      if (active) setDetectedSystemProxy(res);
    });
    return () => {
      active = false;
    };
  }, [open]);

  // Track which (open, accountId) was already loaded so background heartbeat refreshes don't wipe user drafts
  const loadedFormKeyRef = useRef<string | null>(null);
  const autoTestedKeyRef = useRef<string | null>(null);

  const populateFormFromAccount = useCallback((acc: AccountSummary) => {
    setDisplayNameInput(acc.displayName);
    setEmailInput(acc.email);
    setProviderInput(acc.provider);
    setPasswordInput('');
    setShowPassword(false);
    setShowFallbackAppPwd(false);
    setImapHostInput(acc.imapHost);
    setImapPortInput(acc.imapPort);
    setSmtpHostInput(acc.smtpHost);
    setSmtpPortInput(acc.smtpPort);
    setProxyInput(acc.proxyUrl ?? '');
    setAutoAppendSentInput(acc.autoAppendSent);
    setColorHexInput(acc.colorHex || '#007aff');
    setSignatureInput(acc.signature ?? '');
    setHealthReport(null);
    setAccountErrorMsg(null);
    setConfirmDelete(false);
    setShowRawDiagnosis(false);
    resetRevealState();
  }, [resetRevealState]);

  const isSingleAccountMode = initialAccount !== null;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (migrationOpen) return;
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, migrationOpen, onClose]);

  useEffect(() => {
    if (!open) {
      setMigrationOpen(false);
      loadedFormKeyRef.current = null;
      autoTestedKeyRef.current = null;
      loadedAiKeyRef.current = null;
      loadedSyncKeyRef.current = false;
      setAiTestResult(null);
      setAiErrorMsg(null);
      setSyncTestResult(null);
      setSyncFeedback(null);
      resetRevealState();
      resetPinMgrState();
      return;
    }
    if (!loadedSyncKeyRef.current) {
      loadedSyncKeyRef.current = true;
      const rs = settings.remoteSync;
      setSyncEnabled(Boolean(rs?.enabled));
      setSyncServerUrl(rs?.serverUrl ?? '');
      setSyncRemoteDir(rs?.remoteDir || '/openmail-sync');
      setSyncUsername(rs?.username ?? '');
      setSyncPassword('');
      setShowSyncPassword(false);
      setSyncPassphrase('');
      setShowSyncPassphrase(false);
      setSyncProxyUrl(rs?.proxyUrl ?? '');
      setSyncAutoPull(Boolean(rs?.autoPullOnStartup));
      setSyncTestResult(null);
      setSyncFeedback(null);
    }
    if (initialAccount) {
      setTab('accounts');
      setSelectedAccId(initialAccount.id);
    } else {
      setTab(initialTab ?? 'general');
    }
  }, [open, initialAccount, initialTab, resetRevealState, resetPinMgrState, settings.remoteSync]);

  useEffect(() => {
    if (!open) return;
    const preset =
      AI_PROVIDER_PRESETS.find((p) => p.id === selectedAiId) ?? AI_PROVIDER_PRESETS[0];
    const key = `${open}:ai:${preset.id}`;
    if (loadedAiKeyRef.current === key) return;
    loadedAiKeyRef.current = key;
    const saved = settings.aiProviders.find((p) => p.id === preset.id);
    setAiApiKeyInput('');
    setShowAiApiKey(false);
    setAiBaseUrlInput(saved?.baseUrl || preset.defaultBaseUrl);
    setAiModelInput(saved?.model || preset.defaultModel);
    setAiProxyInput(saved ? saved.proxyUrl ?? '' : preset.recommendDirect ? 'direct' : '');
    setAiTestResult(null);
    setAiErrorMsg(null);
  }, [open, selectedAiId, settings.aiProviders]);

  useEffect(() => {
    if (!open) return;
    const acc = isSingleAccountMode
      ? accounts.find((a) => a.id === initialAccount.id)
      : accounts.find((a) => a.id === selectedAccId) ?? accounts[0];
    if (!acc) return;
    if (acc.id !== selectedAccId) {
      setSelectedAccId(acc.id);
    }
    const key = `${open}:${acc.id}`;
    if (loadedFormKeyRef.current !== key) {
      loadedFormKeyRef.current = key;
      populateFormFromAccount(acc);
    }
  }, [open, isSingleAccountMode, initialAccount, selectedAccId, accounts, populateFormFromAccount]);

  const activeAccount = isSingleAccountMode
    ? accounts.find((a) => a.id === initialAccount.id) ?? null
    : accounts.find((a) => a.id === selectedAccId) ?? accounts[0] ?? null;

  const runHealthTestForId = useCallback(
    async (accountId: string) => {
      setTesting(true);
      setAccountErrorMsg(null);
      try {
        const report = await mailApi.accountTestConnection(accountId, settings.demoMode);
        setHealthReport(report);
        if (report.ok) {
          await refreshData();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setAccountErrorMsg(msg);
        showToast(msg);
      } finally {
        setTesting(false);
      }
    },
    [refreshData, settings.demoMode, showToast],
  );

  useEffect(() => {
    if (!open || !autoRunTest || tab !== 'accounts' || !activeAccount) return;
    const key = `${open}:${activeAccount.id}:autotest`;
    if (autoTestedKeyRef.current === key) return;
    autoTestedKeyRef.current = key;
    void runHealthTestForId(activeAccount.id);
  }, [open, autoRunTest, tab, activeAccount, runHealthTestForId]);

  const buildRemoteSyncPayload = () => ({
    enabled: syncEnabled,
    serverUrl: syncServerUrl.trim(),
    remoteDir: syncRemoteDir.trim() || '/openmail-sync',
    username: syncUsername.trim(),
    password: syncPassword.trim() || null,
    passphrase: syncPassphrase.trim() || null,
    proxyUrl: syncProxyUrl.trim() || null,
    autoPullOnStartup: syncAutoPull,
  });

  const handleRemoteSyncTest = async () => {
    setSyncBusy('test');
    setSyncFeedback(null);
    setSyncTestResult(null);
    try {
      const res = await mailApi.remoteSyncTest(buildRemoteSyncPayload());
      setSyncTestResult(res);
      setSyncFeedback({ kind: 'ok', text: res.message });
    } catch (err) {
      setSyncFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleRemoteSyncSave = async () => {
    setSyncBusy('save');
    setSyncFeedback(null);
    try {
      const updated = await mailApi.remoteSyncSave(buildRemoteSyncPayload());
      useMailStore.setState({ settings: updated });
      setSyncPassword('');
      setSyncPassphrase('');
      const msg = updated.remoteSync.enabled
        ? '远程同步配置已保存，凭据与加密口令已存入系统钥匙串'
        : '已保存远程同步参数（当前仍保持本地加密模式）';
      setSyncFeedback({ kind: 'ok', text: msg });
      showToast(msg);
    } catch (err) {
      setSyncFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleRemoteSyncPush = async () => {
    setSyncBusy('push');
    setSyncFeedback(null);
    try {
      const saved = await mailApi.remoteSyncSave({
        ...buildRemoteSyncPayload(),
        enabled: true,
      });
      useMailStore.setState({ settings: saved });
      setSyncEnabled(true);
      setSyncPassword('');
      setSyncPassphrase('');
      const res = await mailApi.remoteSyncPush();
      const fresh = await mailApi.getSettings();
      useMailStore.setState({ settings: fresh });
      setSyncFeedback({ kind: 'ok', text: res.message });
      showToast(res.message, 5000);
    } catch (err) {
      setSyncFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleRemoteSyncPull = async () => {
    setSyncBusy('pull');
    setSyncFeedback(null);
    try {
      const saved = await mailApi.remoteSyncSave({
        ...buildRemoteSyncPayload(),
        enabled: true,
      });
      useMailStore.setState({ settings: saved });
      setSyncEnabled(true);
      setSyncPassword('');
      setSyncPassphrase('');
      const res = await mailApi.remoteSyncPull();
      const fresh = await mailApi.getSettings();
      useMailStore.setState({ settings: fresh });
      await refreshData();
      setSyncFeedback({ kind: 'ok', text: res.message });
      showToast(res.message, 5000);
    } catch (err) {
      setSyncFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  const handleRemoteSyncClear = async () => {
    setSyncBusy('clear');
    setSyncFeedback(null);
    setSyncTestResult(null);
    try {
      const updated = await mailApi.remoteSyncClear();
      useMailStore.setState({ settings: updated });
      setSyncEnabled(false);
      setSyncServerUrl('');
      setSyncRemoteDir('/openmail-sync');
      setSyncUsername('');
      setSyncPassword('');
      setSyncPassphrase('');
      setSyncProxyUrl('');
      setSyncAutoPull(false);
      const msg = '已清除远程同步配置，全部数据仅加密保存在本地';
      setSyncFeedback({ kind: 'ok', text: msg });
      showToast(msg);
    } catch (err) {
      setSyncFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSyncBusy(null);
    }
  };

  if (!open) return null;

  const hasConnectionChanges = activeAccount
    ? emailInput.trim() !== activeAccount.email ||
      providerInput !== activeAccount.provider ||
      imapHostInput.trim() !== activeAccount.imapHost ||
      Number(imapPortInput) !== activeAccount.imapPort ||
      smtpHostInput.trim() !== activeAccount.smtpHost ||
      Number(smtpPortInput) !== activeAccount.smtpPort ||
      proxyInput.trim() !== (activeAccount.proxyUrl ?? '') ||
      passwordInput.trim().length > 0
    : false;

  const isFormDirty = activeAccount
    ? displayNameInput !== activeAccount.displayName ||
      hasConnectionChanges ||
      autoAppendSentInput !== activeAccount.autoAppendSent ||
      colorHexInput !== activeAccount.colorHex ||
      signatureInput !== (activeAccount.signature ?? '')
    : false;

  const handleOpenExternal = async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstantColorChange = async (nextHex: string) => {
    if (!activeAccount) return;
    setColorHexInput(nextHex);
    useMailStore.setState((s) => ({
      accounts: s.accounts.map((a) =>
        a.id === activeAccount.id ? { ...a, colorHex: nextHex } : a,
      ),
    }));
    try {
      await mailApi.accountUpdateColor(activeAccount.id, nextHex, settings.demoMode);
      showToast('已更新标识色（无需重连）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(msg);
      setColorHexInput(activeAccount.colorHex);
      useMailStore.setState((s) => ({
        accounts: s.accounts.map((a) =>
          a.id === activeAccount.id ? { ...a, colorHex: activeAccount.colorHex } : a,
        ),
      }));
    }
  };

  const persistAccountChanges = async (): Promise<AccountSummary | null> => {
    if (!activeAccount) return null;
    const updated = await mailApi.accountUpdate(
      {
        accountId: activeAccount.id,
        displayName: displayNameInput.trim() || emailInput.trim().split('@')[0],
        email: emailInput.trim(),
        provider: providerInput,
        imapHost: imapHostInput.trim(),
        imapPort: Number(imapPortInput),
        smtpHost: smtpHostInput.trim(),
        smtpPort: Number(smtpPortInput),
        proxyUrl: proxyInput.trim() || null,
        autoAppendSent: autoAppendSentInput,
        signature: signatureInput,
        colorHex: colorHexInput,
        password: passwordInput.trim() ? passwordInput : null,
      },
      settings.demoMode,
    );
    setPasswordInput('');
    setShowPassword(false);
    resetRevealState();
    await refreshData();
    return updated;
  };

  const handleSaveAccountConfig = async () => {
    if (!activeAccount) return;
    const shouldReconnect = hasConnectionChanges;
    setAccountErrorMsg(null);
    setSavingAccount(true);
    try {
      await persistAccountChanges();
      showToast(shouldReconnect ? '已保存账号配置并触发重连' : '已保存账号设置（无需重连）');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAccountErrorMsg(msg);
      showToast(msg);
    } finally {
      setSavingAccount(false);
    }
  };

  const handleTestAccount = async () => {
    if (!activeAccount) return;
    setAccountErrorMsg(null);
    if (isFormDirty) {
      setSavingAccount(true);
      try {
        await persistAccountChanges();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setAccountErrorMsg(msg);
        showToast(msg);
        setSavingAccount(false);
        return;
      } finally {
        setSavingAccount(false);
      }
    }
    await runHealthTestForId(activeAccount.id);
  };

  const handleReauthorizeGmail = async () => {
    if (!activeAccount) return;
    setAccountErrorMsg(null);
    setReauthorizing(true);
    try {
      await mailApi.accountStartGmailOAuth(settings.demoMode, proxyInput.trim() || null);
      await refreshData();
      showToast('Gmail OAuth 2.0 重新授权成功');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAccountErrorMsg(msg);
      showToast(msg);
    } finally {
      setReauthorizing(false);
    }
  };

  const handleApplyProviderDefaults = () => {
    const preset = PROVIDER_PRESETS.find((p) => p.provider === providerInput);
    if (!preset) return;
    if (preset.imapHost) setImapHostInput(preset.imapHost);
    setImapPortInput(preset.imapPort);
    if (preset.smtpHost) setSmtpHostInput(preset.smtpHost);
    setSmtpPortInput(preset.smtpPort);
    setAutoAppendSentInput(preset.autoAppendSent);
  };

  const handleDeleteAccount = async () => {
    if (!activeAccount) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await mailApi.accountDelete(activeAccount.id, settings.demoMode);
    if (settings.defaultSendAccountId === activeAccount.id) {
      await updateSettings({ defaultSendAccountId: null });
    }
    setConfirmDelete(false);
    loadedFormKeyRef.current = null;
    await refreshData();
    showToast(`已移除账号 ${activeAccount.email}`);
    if (isSingleAccountMode) {
      onClose();
    }
  };

  const handleSaveGmailClient = async () => {
    const updated = await mailApi.saveGmailOAuthClient(
      gmailClientId.trim(),
      gmailClientSecret.trim(),
    );
    await updateSettings(updated);
    setGmailClientId('');
    setGmailClientSecret('');
    showToast('Gmail OAuth2 Client 凭据已安全存入系统密钥库');
  };

  const selectedAiPreset =
    AI_PROVIDER_PRESETS.find((p) => p.id === selectedAiId) ?? AI_PROVIDER_PRESETS[0];
  const savedAiConfig = settings.aiProviders.find((p) => p.id === selectedAiPreset.id) ?? null;

  const handleSaveAiProvider = async (forceActive?: boolean) => {
    setAiErrorMsg(null);
    setAiSaving(true);
    try {
      const updated = await mailApi.aiProviderSave({
        id: selectedAiPreset.id,
        name: selectedAiPreset.name,
        baseUrl: aiBaseUrlInput.trim(),
        model: aiModelInput.trim(),
        proxyUrl: aiProxyInput.trim() || null,
        apiKey: aiApiKeyInput.trim() || null,
        setActive: Boolean(forceActive),
      });
      useMailStore.setState({ settings: updated });
      setAiApiKeyInput('');
      setShowAiApiKey(false);
      showToast(`已保存 ${selectedAiPreset.name} 配置${aiApiKeyInput.trim() ? '（API Key 已加密存入钥匙串）' : ''}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiErrorMsg(msg);
      showToast(msg);
    } finally {
      setAiSaving(false);
    }
  };

  const handleTestAiProvider = async () => {
    setAiErrorMsg(null);
    setAiTestResult(null);
    setAiTesting(true);
    try {
      const res = await mailApi.aiTestConnection({
        id: selectedAiPreset.id,
        name: selectedAiPreset.name,
        baseUrl: aiBaseUrlInput.trim(),
        model: aiModelInput.trim(),
        proxyUrl: aiProxyInput.trim() || null,
        apiKey: aiApiKeyInput.trim() || null,
        setActive: false,
      });
      setAiTestResult(res);
      showToast(`${selectedAiPreset.name} 连接正常 (${res.latencyMs}ms)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiErrorMsg(msg);
    } finally {
      setAiTesting(false);
    }
  };

  const handleSetActiveAiProvider = async (providerId: string | null) => {
    setAiErrorMsg(null);
    try {
      const updated = await mailApi.aiSetActiveProvider(providerId);
      useMailStore.setState({ settings: updated });
      showToast(
        providerId
          ? `已将 ${selectedAiPreset.name} 设为默认 AI 助手`
          : '已取消默认 AI 助手',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiErrorMsg(msg);
      showToast(msg);
    }
  };

  const handleDeleteAiKey = async () => {
    setAiErrorMsg(null);
    try {
      const updated = await mailApi.aiProviderDeleteKey(selectedAiPreset.id);
      useMailStore.setState({ settings: updated });
      setAiApiKeyInput('');
      setAiTestResult(null);
      showToast(`已清除 ${selectedAiPreset.name} 的 API Key`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiErrorMsg(msg);
      showToast(msg);
    }
  };

  const handleUnlockReveal = async () => {
    if (!activeAccount) return;
    setUnlockError(null);
    const isSettingFirstPin = !settings.vaultPinConfigured;
    if (unlockPinInput.trim().length === 0) {
      setUnlockError('请输入解锁 PIN / 密码');
      return;
    }
    if (unlockPinInput.length < 4 || unlockPinInput.length > 32) {
      setUnlockError('解锁 PIN / 密码长度需为 4 至 32 位');
      return;
    }
    if (isSettingFirstPin && unlockPinInput !== unlockPinConfirm) {
      setUnlockError('两次输入的 PIN / 密码不一致');
      return;
    }

    setUnlockLoading(true);
    try {
      let pinToUse = unlockPinInput;
      if (isSettingFirstPin) {
        const updatedSettings = await mailApi.vaultPinSet(
          pinToUse,
          null,
          settings.demoMode,
        );
        useMailStore.setState({ settings: updatedSettings });
        showToast('已启用凭据查看安全锁');
      }
      const pwd = await mailApi.accountRevealPassword(
        activeAccount.id,
        pinToUse,
        settings.demoMode,
      );
      setRevealedPassword(pwd);
      setRevealSecondsLeft(30);
      setUnlockPanelOpen(false);
      setUnlockPinInput('');
      setUnlockPinConfirm('');
      pinToUse = '';
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : String(err));
    } finally {
      setUnlockLoading(false);
    }
  };

  const handleCopyRevealedPassword = async () => {
    if (!revealedPassword) return;
    try {
      await navigator.clipboard?.writeText(revealedPassword);
      showToast('已复制已存授权码');
    } catch {
      showToast('复制失败，请手动选中复制');
    }
  };

  const handlePinMgrSubmit = async () => {
    setPinMgrError(null);
    setPinMgrBusy(true);
    try {
      if (pinMgrMode === 'set' || pinMgrMode === 'change') {
        if (pinMgrMode === 'change' && !pinMgrCurrent) {
          setPinMgrError('请输入原解锁 PIN / 密码');
          setPinMgrBusy(false);
          return;
        }
        if (pinMgrNew.length < 4 || pinMgrNew.length > 32) {
          setPinMgrError('新 PIN / 密码长度需为 4 至 32 位');
          setPinMgrBusy(false);
          return;
        }
        if (pinMgrNew !== pinMgrConfirm) {
          setPinMgrError('两次输入的新 PIN / 密码不一致');
          setPinMgrBusy(false);
          return;
        }
        const updated = await mailApi.vaultPinSet(
          pinMgrNew,
          pinMgrMode === 'change' ? pinMgrCurrent : null,
          settings.demoMode,
        );
        useMailStore.setState({ settings: updated });
        showToast(pinMgrMode === 'change' ? '已更新凭据查看安全锁' : '已启用凭据查看安全锁');
        resetPinMgrState();
      } else if (pinMgrMode === 'clear') {
        if (!pinMgrCurrent) {
          setPinMgrError('请输入当前解锁 PIN / 密码以确认移除');
          setPinMgrBusy(false);
          return;
        }
        const updated = await mailApi.vaultPinClear(pinMgrCurrent, settings.demoMode);
        useMailStore.setState({ settings: updated });
        resetRevealState();
        resetPinMgrState();
        showToast('已移除凭据查看安全锁');
      }
    } catch (err) {
      setPinMgrError(err instanceof Error ? err.message : String(err));
    } finally {
      setPinMgrBusy(false);
    }
  };

  const formattedRevealedPassword =
    revealedPassword && providerInput === 'gmail' && revealedPassword.length === 16
      ? revealedPassword.replace(/(.{4})(?=.)/g, '$1 ')
      : revealedPassword;

  const activeDiagnosis = activeAccount ? parseAccountDiagnosis(activeAccount) : null;

  const renderAccountEditor = () => {
    if (!activeAccount) {
      return (
        <div className="flex flex-col items-center justify-center py-12 text-zinc-400">
          未找到该账号信息，可能已被移除
        </div>
      );
    }

    return (
      <div className="space-y-3.5">
                      {/* Header + delete */}
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-sm flex items-center gap-2">
                            <span>{activeAccount.email}</span>
                            <span className="text-[10.5px] font-normal px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/8 text-zinc-500 dark:text-zinc-300">
                              {activeAccount.authType === 'oauth2' ? 'OAuth 2.0' : '授权码/应用密码'}
                            </span>
                          </div>
                          <div className="text-zinc-500 mt-0.5">
                            IMAP {activeAccount.imapHost}:{activeAccount.imapPort} · SMTP{' '}
                            {activeAccount.smtpHost}:{activeAccount.smtpPort}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              const isDefault = settings.defaultSendAccountId === activeAccount.id;
                              void updateSettings({
                                defaultSendAccountId: isDefault ? null : activeAccount.id,
                              });
                              showToast(
                                isDefault
                                  ? '已取消默认发信邮箱（恢复自动选择）'
                                  : `已将 ${activeAccount.email} 设为默认发信邮箱`,
                              );
                            }}
                            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              settings.defaultSendAccountId === activeAccount.id
                                ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                                : 'border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff]/50 hover:text-[#007aff]'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>
                              {settings.defaultSendAccountId === activeAccount.id
                                ? '默认发信邮箱'
                                : '设为默认发信'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteAccount()}
                            className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition cursor-pointer ${
                              confirmDelete
                                ? 'bg-rose-600 text-white'
                                : 'text-rose-600 hover:bg-rose-500/12'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{confirmDelete ? '确认移除？' : '移除账号'}</span>
                          </button>
                        </div>
                      </div>

                      {/* Real-time diagnosis card */}
                      {activeDiagnosis && (
                        <div
                          className={`p-3 rounded-xl border space-y-1.5 ${
                            activeDiagnosis.severity === 'ok'
                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                              : activeDiagnosis.severity === 'auth'
                                ? 'bg-rose-500/10 border-rose-500/25 text-rose-800 dark:text-rose-200'
                                : 'bg-amber-500/10 border-amber-500/25 text-amber-800 dark:text-amber-200'
                          }`}
                        >
                          <div className="font-semibold flex items-center gap-1.5">
                            {activeDiagnosis.severity === 'ok' ? (
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                            ) : (
                              <AlertTriangle className="w-4 h-4 shrink-0" />
                            )}
                            <span>
                              当前状态：{activeDiagnosis.category}
                            </span>
                          </div>
                          <p className="leading-relaxed opacity-90">{activeDiagnosis.summary}</p>
                          {activeDiagnosis.rawError && (
                            <div>
                              <button
                                type="button"
                                onClick={() => setShowRawDiagnosis((v) => !v)}
                                className="inline-flex items-center gap-0.5 text-[11px] underline opacity-80 hover:opacity-100 cursor-pointer"
                              >
                                <span>{showRawDiagnosis ? '收起原始错误' : '查看原始错误信息'}</span>
                                <ChevronDown
                                  className={`w-3 h-3 transition-transform ${
                                    showRawDiagnosis ? 'rotate-180' : ''
                                  }`}
                                />
                              </button>
                              {showRawDiagnosis && (
                                <pre className="mt-1 p-2 rounded-lg bg-black/5 dark:bg-black/30 text-[10.5px] font-mono whitespace-pre-wrap break-all select-text">
                                  {activeDiagnosis.rawError}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Editable account identity */}
                      <div className="grid grid-cols-3 gap-2.5">
                        <div>
                          <label className="block text-zinc-500 mb-1">显示名称</label>
                          <input
                            type="text"
                            value={displayNameInput}
                            onChange={(e) => setDisplayNameInput(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                        <div>
                          <label className="block text-zinc-500 mb-1">邮箱地址</label>
                          <input
                            type="email"
                            value={emailInput}
                            onChange={(e) => setEmailInput(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="text-zinc-500">服务商</label>
                            <button
                              type="button"
                              onClick={handleApplyProviderDefaults}
                              className="text-[11px] text-[#007aff] hover:underline cursor-pointer"
                            >
                              套用默认端口
                            </button>
                          </div>
                          <select
                            value={providerInput}
                            onChange={(e) => setProviderInput(e.target.value as MailProvider)}
                            className="w-full h-9 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          >
                            {PROVIDER_PRESETS.map((p) => (
                              <option key={p.provider} value={p.provider}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Credentials update / OAuth re-auth */}
                      {activeAccount.authType === 'oauth2' ? (
                        <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-black/6 dark:border-white/8 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <div className="font-medium">Google OAuth 2.0 授权状态</div>
                              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                如授权失效或被吊销，可重新唤起浏览器授权；或改用 16 位应用专用密码。
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={reauthorizing}
                              onClick={() => void handleReauthorizeGmail()}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 shrink-0 cursor-pointer"
                            >
                              {reauthorizing ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                              <span>重新发起 OAuth 2.0 授权</span>
                            </button>
                          </div>

                          <div className="pt-1 border-t border-black/6 dark:border-white/8">
                            <button
                              type="button"
                              onClick={() => setShowFallbackAppPwd((v) => !v)}
                              className="text-[11px] text-[#007aff] hover:underline cursor-pointer"
                            >
                              {showFallbackAppPwd
                                ? '收起应用专用密码输入'
                                : '改用 Google 16 位应用专用密码（免 OAuth Client ID）'}
                            </button>
                            {showFallbackAppPwd && (
                              <div className="mt-2 space-y-1.5">
                                <div className="relative">
                                  <input
                                    type={showPassword ? 'text' : 'password'}
                                    autoComplete="new-password"
                                    value={passwordInput}
                                    onChange={(e) => setPasswordInput(e.target.value)}
                                    placeholder="输入 16 位应用专用密码，保存后将切换为应用密码模式"
                                    className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setShowPassword((v) => !v)}
                                    aria-label={showPassword ? '隐藏授权码' : '显示授权码'}
                                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 cursor-pointer"
                                  >
                                    {showPassword ? (
                                      <EyeOff className="w-3.5 h-3.5" />
                                    ) : (
                                      <Eye className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <label className="text-zinc-500">
                              {providerInput === 'gmail'
                                ? 'Google 16 位应用专用密码（留空保持不变）'
                                : '客户端授权码 / 应用专用密码（留空保持不变）'}
                            </label>
                            <div className="flex items-center gap-3">
                              {revealedPassword !== null ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRevealedPassword(null);
                                    setRevealSecondsLeft(0);
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                                >
                                  <LockOpen className="w-3 h-3" />
                                  <span>已解锁 · {revealSecondsLeft}s</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUnlockPanelOpen((v) => !v);
                                    setUnlockError(null);
                                  }}
                                  className="inline-flex items-center gap-1 text-[11px] text-[#007aff] hover:underline cursor-pointer"
                                >
                                  <Lock className="w-3 h-3" />
                                  <span>{unlockPanelOpen ? '收起解锁' : '解锁查看已存密码'}</span>
                                </button>
                              )}
                              {providerInput === 'gmail' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleOpenExternal('https://myaccount.google.com/apppasswords')
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] text-[#007aff] hover:underline cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>前往 Google 生成应用专用密码</span>
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="relative">
                            <input
                              type={showPassword ? 'text' : 'password'}
                              autoComplete="new-password"
                              value={passwordInput}
                              onChange={(e) => setPasswordInput(e.target.value)}
                              placeholder="已加密存入钥匙串，留空保持不变，输入新授权码可更新"
                              className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((v) => !v)}
                              aria-label={showPassword ? '隐藏授权码' : '显示授权码'}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                            >
                              {showPassword ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>

                          {unlockPanelOpen && revealedPassword === null && (
                            <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/70 border border-black/8 dark:border-white/10 space-y-2">
                              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-200">
                                <ShieldCheck className="w-3.5 h-3.5 text-[#007aff]" />
                                <span>
                                  {settings.vaultPinConfigured
                                    ? '输入解锁 PIN / 密码以查看已存授权码'
                                    : '首次查看需设置安全锁（4–32 位 PIN 码或密码）'}
                                </span>
                              </div>
                              <div
                                className={`grid gap-2 ${
                                  settings.vaultPinConfigured ? 'grid-cols-1 sm:grid-cols-[1fr_auto]' : 'grid-cols-1 sm:grid-cols-2'
                                }`}
                              >
                                <input
                                  type="password"
                                  autoComplete="off"
                                  value={unlockPinInput}
                                  onChange={(e) => setUnlockPinInput(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && settings.vaultPinConfigured) {
                                      e.preventDefault();
                                      void handleUnlockReveal();
                                    }
                                  }}
                                  placeholder={
                                    settings.vaultPinConfigured
                                      ? '输入 PIN 码或解锁密码'
                                      : '设置 PIN / 解锁密码（4–32 位）'
                                  }
                                  className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                                />
                                {!settings.vaultPinConfigured ? (
                                  <input
                                    type="password"
                                    autoComplete="off"
                                    value={unlockPinConfirm}
                                    onChange={(e) => setUnlockPinConfirm(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void handleUnlockReveal();
                                      }
                                    }}
                                    placeholder="再次确认 PIN / 解锁密码"
                                    className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    disabled={unlockLoading}
                                    onClick={() => void handleUnlockReveal()}
                                    className="h-8 px-3.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                                  >
                                    {unlockLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                    <span>解锁查看</span>
                                  </button>
                                )}
                              </div>
                              {!settings.vaultPinConfigured && (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                                    仅以 PBKDF2-HMAC-SHA256 加盐哈希存入系统钥匙串，不保存明文 PIN。
                                  </span>
                                  <button
                                    type="button"
                                    disabled={unlockLoading}
                                    onClick={() => void handleUnlockReveal()}
                                    className="h-8 px-3.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                                  >
                                    {unlockLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                    <span>设置并解锁查看</span>
                                  </button>
                                </div>
                              )}
                              {unlockError && (
                                <div className="text-[11px] text-rose-600 dark:text-rose-400">
                                  {unlockError}
                                </div>
                              )}
                            </div>
                          )}

                          {revealedPassword !== null && (
                            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200">
                                  <LockOpen className="w-3.5 h-3.5" />
                                  <span>已解密显示（{revealSecondsLeft}s 后自动隐藏）</span>
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyRevealedPassword()}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 dark:bg-zinc-900/70 border border-emerald-500/30 text-[11px] text-emerald-800 dark:text-emerald-200 hover:bg-white cursor-pointer"
                                  >
                                    <Copy className="w-3 h-3" />
                                    <span>复制</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRevealedPassword(null);
                                      setRevealSecondsLeft(0);
                                    }}
                                    className="text-[11px] text-zinc-600 dark:text-zinc-300 hover:underline cursor-pointer"
                                  >
                                    立即隐藏
                                  </button>
                                </div>
                              </div>
                              <div
                                data-testid="revealed-account-password"
                                className="px-2.5 py-1.5 rounded-lg bg-white/85 dark:bg-zinc-900/85 border border-emerald-500/20 font-mono text-[13px] tracking-wider text-zinc-900 dark:text-zinc-100 select-all break-all"
                              >
                                {formattedRevealedPassword}
                              </div>
                              <p className="text-[10.5px] text-emerald-900/75 dark:text-emerald-200/75">
                                此处仅作只读核对，不会修改已保存凭据或触发重连。
                              </p>
                            </div>
                          )}
                        </div>
                      )}

                      {/* IMAP / SMTP server & port */}
                      <div className="grid grid-cols-4 gap-2">
                        <div className="col-span-3">
                          <label className="block text-zinc-500 mb-1">IMAP 服务器</label>
                          <input
                            type="text"
                            value={imapHostInput}
                            onChange={(e) => setImapHostInput(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                        <div>
                          <label className="block text-zinc-500 mb-1">IMAP 端口</label>
                          <input
                            type="number"
                            value={imapPortInput}
                            onChange={(e) => setImapPortInput(Number(e.target.value))}
                            className="w-full h-9 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-4 gap-2">
                        <div className="col-span-3">
                          <label className="block text-zinc-500 mb-1">SMTP 服务器</label>
                          <input
                            type="text"
                            value={smtpHostInput}
                            onChange={(e) => setSmtpHostInput(e.target.value)}
                            className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                        <div>
                          <label className="block text-zinc-500 mb-1">SMTP 端口</label>
                          <input
                            type="number"
                            value={smtpPortInput}
                            onChange={(e) => setSmtpPortInput(Number(e.target.value))}
                            className="w-full h-9 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>
                      </div>

                      {/* Proxy & Color */}
                      <div className="space-y-3">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                            <label className="flex items-center gap-1 text-zinc-500">
                              <Globe className="w-3.5 h-3.5" />
                              <span>独立代理</span>
                            </label>
                            <div className="flex items-center gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() => setProxyInput('system')}
                                className="text-[#007aff] hover:underline cursor-pointer"
                              >
                                跟随系统
                              </button>
                              {detectedSystemProxy && (
                                <button
                                  type="button"
                                  onClick={() => setProxyInput(detectedSystemProxy)}
                                  className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                                >
                                  填入 {detectedSystemProxy}
                                </button>
                              )}
                              {proxyInput && (
                                <button
                                  type="button"
                                  onClick={() => setProxyInput('')}
                                  className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:underline cursor-pointer"
                                >
                                  清空
                                </button>
                              )}
                            </div>
                          </div>
                          <input
                            type="text"
                            value={proxyInput}
                            onChange={(e) => setProxyInput(e.target.value)}
                            placeholder="留空自动（Gmail 优先系统代理），或 127.0.0.1:端口"
                            className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                          />
                        </div>

                        <div>
                          <label className="block text-zinc-500 mb-1.5">
                            账号标识色（点击色块或色盘即时生效，无需重连）
                          </label>
                          <AccountColorPicker
                            value={colorHexInput}
                            onChange={setColorHexInput}
                            onCommit={(nextHex) => void handleInstantColorChange(nextHex)}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-zinc-500 mb-1">默认发信签名档</label>
                        <textarea
                          rows={2}
                          value={signatureInput}
                          onChange={(e) => setSignatureInput(e.target.value)}
                          className="w-full p-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                        />
                      </div>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={autoAppendSentInput}
                          onChange={(e) => setAutoAppendSentInput(e.target.checked)}
                        />
                        <span>发信后校验并自动补写已发送文件夹（163 / QQ 推荐开启）</span>
                      </label>

                      {accountErrorMsg && (
                        <div className="p-2.5 rounded-xl bg-rose-500/12 border border-rose-500/25 text-rose-600 dark:text-rose-300">
                          {accountErrorMsg}
                        </div>
                      )}

                      <div className="flex items-center justify-between pt-1">
                        <button
                          type="button"
                          disabled={testing || savingAccount}
                          onClick={() => void handleTestAccount()}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 cursor-pointer"
                        >
                          <Activity className="w-3.5 h-3.5 text-[#007aff]" />
                          <span>
                            {testing
                              ? '正在检测 IMAP/SMTP...'
                              : isFormDirty
                                ? '保存并体检连通性'
                                : '一键连通性体检'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={savingAccount || testing}
                          onClick={() => void handleSaveAccountConfig()}
                          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 cursor-pointer"
                        >
                          {savingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>{hasConnectionChanges ? '保存并重连' : '保存设置'}</span>
                        </button>
                      </div>

                      {healthReport && (
                        <div
                          className={`p-3 rounded-xl border ${
                            healthReport.ok
                              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-200'
                              : 'bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          <div className="font-medium flex items-center gap-1.5">
                            {healthReport.ok ? (
                              <CheckCircle2 className="w-4 h-4" />
                            ) : (
                              <ShieldAlert className="w-4 h-4" />
                            )}
                            <span>
                              IMAP {healthReport.imapOk ? `正常 (${healthReport.imapLatencyMs}ms)` : '失败'} · SMTP{' '}
                              {healthReport.smtpOk ? `正常 (${healthReport.smtpLatencyMs}ms)` : '失败'}
                              {healthReport.imapIdSent ? ' · 已发送 IMAP ID' : ''}
                            </span>
                          </div>
                          {healthReport.foldersDetected.length > 0 && (
                            <div className="mt-1 opacity-85">
                              探测目录：{healthReport.foldersDetected.join(', ')}
                            </div>
                          )}
                          {healthReport.errorMessage && (
                            <div className="mt-1 leading-relaxed">{healthReport.errorMessage}</div>
                          )}
                        </div>
                      )}
      </div>
    );
  };

  if (isSingleAccountMode) {
    const headerColor = activeAccount?.colorHex ?? initialAccount.colorHex ?? '#007aff';
    const headerName = activeAccount?.displayName ?? initialAccount.displayName;
    const headerEmail = activeAccount?.email ?? initialAccount.email;

    return (
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
      >
        <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden text-xs flex flex-col max-h-[86vh]">
          <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-3 h-3 rounded-full shrink-0 ring-2 ring-black/10 dark:ring-white/15"
                style={{ backgroundColor: headerColor }}
              />
              <div className="min-w-0">
                <h3 className="text-sm font-semibold truncate">账号设置 · {headerName}</h3>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                  {headerEmail}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 border border-black/10 dark:border-white/12 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                Esc
              </kbd>
              <button
                type="button"
                aria-label="关闭设置"
                title="关闭 (Esc)"
                onClick={onClose}
                className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
            {renderAccountEditor()}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-4xl h-[min(680px,84vh)] rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden text-xs flex flex-col">
        <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <h3 className="text-sm font-semibold shrink-0">系统设置与账户维护</h3>
            <div className="flex items-center gap-1 bg-black/5 dark:bg-white/8 p-0.5 rounded-lg">
              {[
                { id: 'general', label: '常规与外观' },
                { id: 'accounts', label: `账号管理 (${accounts.length})` },
                { id: 'sync', label: '远程同步' },
                { id: 'ai', label: 'AI 助手' },
                { id: 'oauth', label: 'Gmail OAuth2' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id as typeof tab)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer whitespace-nowrap ${
                    tab === t.id
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 border border-black/10 dark:border-white/12 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
              Esc
            </kbd>
            <button
              type="button"
              aria-label="关闭设置"
              title="关闭 (Esc)"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {tab === 'general' && (
          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
            <div className="max-w-2xl mx-auto space-y-4">
              <div className="grid grid-cols-3 gap-2">
                {(['system', 'light', 'dark'] as const).map((theme) => (
                  <button
                    key={theme}
                    type="button"
                    onClick={() => void setThemeWithTransition(theme)}
                    className={`py-2.5 rounded-xl border font-medium cursor-pointer ${
                      settings.theme === theme
                        ? 'border-[#007aff] bg-[#007aff]/10 text-[#007aff]'
                        : 'border-black/10 dark:border-white/10'
                    }`}
                  >
                    {theme === 'system' ? '跟随系统' : theme === 'light' ? '浅色模式' : '深色模式'}
                  </button>
                ))}
              </div>

              <label className="flex items-center justify-between p-3 rounded-xl border border-black/8 dark:border-white/10 cursor-pointer">
                <div>
                  <div className="font-medium">关闭主窗口时最小化到系统托盘</div>
                  <div className="text-zinc-500 mt-0.5">保持 IMAP IDLE 长连接后台收信与推送</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.minimizeToTrayOnClose}
                  onChange={(e) =>
                    void updateSettings({ minimizeToTrayOnClose: e.target.checked })
                  }
                />
              </label>

              <label className="flex items-center justify-between gap-4 p-3 rounded-xl border border-black/8 dark:border-white/10 cursor-pointer">
                <div>
                  <div className="font-medium">自动经本地代理安全加载远程图片</div>
                  <div className="text-zinc-500 mt-0.5">
                    开启后打开邮件时直接经本地隐私代理加载远程图片（仍剥离 Referer/Cookie 并拦截 1×1 追踪像素）；关闭则每封邮件手动按需加载
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoLoadRemoteImages}
                  onChange={(e) =>
                    void updateSettings({ autoLoadRemoteImages: e.target.checked })
                  }
                />
              </label>

              <div className="p-3 rounded-xl border border-black/8 dark:border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium">默认发信邮箱</div>
                  <div className="text-zinc-500 mt-0.5">
                    点击「写邮件」或按 Ctrl/Cmd+N 时优先使用该账号发信；写信窗口内也可随时下拉或 Alt+1~9 切换
                  </div>
                </div>
                <select
                  aria-label="默认发信邮箱"
                  value={settings.defaultSendAccountId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value || null;
                    void updateSettings({ defaultSendAccountId: nextId });
                    const picked = accounts.find((a) => a.id === nextId);
                    showToast(
                      picked
                        ? `已将 ${picked.email} 设为默认发信邮箱`
                        : '已恢复自动选择默认发信邮箱',
                    );
                  }}
                  className="h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs sm:max-w-[230px] shrink-0"
                >
                  <option value="">自动（优先首个绑定账号）</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.displayName} ({acc.email})
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center justify-between p-3 rounded-xl border border-black/8 dark:border-white/10 cursor-pointer">
                <div>
                  <div className="font-medium">预览 Windows 11 右上角窗口控制栏</div>
                  <div className="text-zinc-500 mt-0.5">在 macOS 开发机上切换显示 Win11 原生感右上角最小化/最大化/关闭按钮</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.previewWin11Controls}
                  onChange={(e) =>
                    void updateSettings({ previewWin11Controls: e.target.checked })
                  }
                />
              </label>

              {/* Security lock (PIN / password) for revealing stored app passwords */}
              <div className="p-3.5 rounded-xl border border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-800/40 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-[#007aff]" />
                      <span>凭据查看安全锁（PIN / 解锁密码）</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${
                          settings.vaultPinConfigured
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-black/6 dark:bg-white/10 text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {settings.vaultPinConfigured ? '已启用' : '未设置'}
                      </span>
                    </div>
                    <p className="text-zinc-500 dark:text-zinc-400 mt-0.5">
                      保护账号设置中已存 16 位应用专用密码 / 授权码的只读查看；仅在系统钥匙串保存加盐哈希，连续输错 5 次锁定 60 秒。
                    </p>
                  </div>

                  {pinMgrMode === 'idle' && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!settings.vaultPinConfigured ? (
                        <button
                          type="button"
                          onClick={() => {
                            setPinMgrMode('set');
                            setPinMgrError(null);
                          }}
                          className="px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                        >
                          设置安全锁
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setPinMgrMode('change');
                              setPinMgrError(null);
                            }}
                            className="px-2.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                          >
                            修改
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setPinMgrMode('clear');
                              setPinMgrError(null);
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/12 cursor-pointer"
                          >
                            移除
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                {pinMgrMode !== 'idle' && (
                  <div className="pt-2 border-t border-black/6 dark:border-white/8 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(pinMgrMode === 'change' || pinMgrMode === 'clear') && (
                        <input
                          type="password"
                          autoComplete="off"
                          value={pinMgrCurrent}
                          onChange={(e) => setPinMgrCurrent(e.target.value)}
                          placeholder="输入当前 PIN / 解锁密码"
                          className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                        />
                      )}
                      {(pinMgrMode === 'set' || pinMgrMode === 'change') && (
                        <>
                          <input
                            type="password"
                            autoComplete="off"
                            value={pinMgrNew}
                            onChange={(e) => setPinMgrNew(e.target.value)}
                            placeholder="新 PIN / 解锁密码（4–32 位）"
                            className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                          />
                          <input
                            type="password"
                            autoComplete="off"
                            value={pinMgrConfirm}
                            onChange={(e) => setPinMgrConfirm(e.target.value)}
                            placeholder="再次确认新 PIN / 解锁密码"
                            className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                          />
                        </>
                      )}
                    </div>
                    {pinMgrError && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-400">
                        {pinMgrError}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={resetPinMgrState}
                        className="px-3 py-1 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={pinMgrBusy}
                        onClick={() => void handlePinMgrSubmit()}
                        className={`px-3 py-1 rounded-lg text-white font-medium disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer ${
                          pinMgrMode === 'clear'
                            ? 'bg-rose-600 hover:bg-rose-700'
                            : 'bg-[#007aff] hover:bg-[#0066d6]'
                        }`}
                      >
                        {pinMgrBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>
                          {pinMgrMode === 'clear' ? '确认移除安全锁' : '保存安全锁'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* In-app GitHub Release Updater */}
              <div className="p-3.5 rounded-xl border border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-800/40 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium flex items-center gap-1.5">
                      <ArrowDownToLine className="w-4 h-4 text-[#007aff]" />
                      <span>软件更新 (GitHub Release)</span>
                      <span className="px-1.5 py-0.5 rounded bg-black/6 dark:bg-white/10 text-[10.5px] font-mono">
                        v{appVersion}
                      </span>
                    </div>
                    <p className="text-zinc-500 dark:text-zinc-400 mt-0.5">
                      {updateStatus === 'checking'
                        ? '正在连接 GitHub Releases 检查更新...'
                        : updateStatus === 'up_to_date'
                          ? `当前 v${appVersion} 已是最新版本`
                          : updateStatus === 'available' && availableUpdate
                            ? `检测到新版本 v${availableUpdate.version}（已签名校验，支持应用内热更新重启）`
                            : updateStatus === 'downloading'
                              ? `正在下载更新包 (${updateProgress.percent ?? 0}%)...`
                              : updateStatus === 'installing'
                                ? '下载完成，正在验证签名并准备重启...'
                                : updateStatus === 'error' && updateError
                                  ? `检查或安装更新失败：${updateError}`
                                  : '推新版本到 GitHub Release 后，可在此直接下载签名包并自动重启升级'}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={
                      updateStatus === 'checking' ||
                      updateStatus === 'downloading' ||
                      updateStatus === 'installing'
                    }
                    onClick={() => void checkForUpdate({ silent: false })}
                    className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${updateStatus === 'checking' ? 'animate-spin text-[#007aff]' : ''}`}
                    />
                    <span>{updateStatus === 'checking' ? '检查中...' : '检查更新'}</span>
                  </button>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-[11px] text-zinc-500">
                      更新下载代理（留空自动跟随系统代理；也支持直接填 127.0.0.1:端口）
                    </label>
                    {detectedSystemProxy && (
                      <button
                        type="button"
                        onClick={() => setUpdateProxyUrl(detectedSystemProxy)}
                        className="text-[11px] text-[#007aff] hover:underline shrink-0 cursor-pointer"
                      >
                        填入系统代理 ({detectedSystemProxy})
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={updateProxyUrl}
                    onChange={(e) => setUpdateProxyUrl(e.target.value)}
                    placeholder={
                      detectedSystemProxy
                        ? `留空自动使用系统代理 (${detectedSystemProxy})`
                        : '留空跟随系统网络；如 socks5://127.0.0.1:7897 或 127.0.0.1:7897'
                    }
                    className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                  />
                </div>

                {availableUpdate && (
                  <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-emerald-800 dark:text-emerald-200">
                        可用更新：v{availableUpdate.version}
                      </span>
                      <button
                        type="button"
                        disabled={
                          updateStatus === 'downloading' || updateStatus === 'installing'
                        }
                        onClick={() => void installAvailableUpdate()}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-medium disabled:opacity-50 cursor-pointer"
                      >
                        {(updateStatus === 'downloading' || updateStatus === 'installing') && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        )}
                        <span>
                          {updateStatus === 'downloading'
                            ? `下载中 ${updateProgress.percent ?? 0}%`
                            : updateStatus === 'installing'
                              ? '正在安装重启...'
                              : '立即下载并重启更新'}
                        </span>
                      </button>
                    </div>
                    {availableUpdate.body && (
                      <p className="text-[11px] text-emerald-900/85 dark:text-emerald-200/85 whitespace-pre-wrap leading-relaxed">
                        {availableUpdate.body}
                      </p>
                    )}
                    {(updateStatus === 'downloading' || updateStatus === 'installing') && (
                      <div className="h-1.5 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                        <div
                          className="h-full bg-[#007aff] transition-all duration-200"
                          style={{ width: `${updateProgress.percent ?? 15}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'accounts' &&
          (accounts.length === 0 ? (
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 text-zinc-400 p-6">
              <div>当前模式下暂无账号</div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onOpenAddAccount && (
                  <button
                    type="button"
                    onClick={onOpenAddAccount}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加邮箱账号</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMigrationMode('import');
                    setMigrationOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/10 font-medium cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入迁移账号</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex overflow-hidden">
              {/* Left account rail */}
              <div className="w-60 shrink-0 border-r border-black/8 dark:border-white/10 bg-zinc-50/75 dark:bg-zinc-950/40 flex flex-col">
                <div className="px-3 py-2.5 border-b border-black/6 dark:border-white/8 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 shrink-0">
                  已绑定账号 ({accounts.length})
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-2 space-y-1">
                  {accounts.map((acc) => {
                    const selected = acc.id === activeAccount?.id;
                    const statusDotClass =
                      acc.syncStatus === 'online'
                        ? 'bg-emerald-500'
                        : acc.syncStatus === 'syncing'
                          ? 'bg-sky-500 animate-pulse'
                          : acc.syncStatus === 'auth_error'
                            ? 'bg-rose-500'
                            : 'bg-amber-500';
                    const statusTitle =
                      acc.syncStatus === 'online'
                        ? '在线'
                        : acc.syncStatus === 'syncing'
                          ? '同步中'
                          : acc.syncStatus === 'auth_error'
                            ? '认证异常'
                            : '离线';
                    return (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => setSelectedAccId(acc.id)}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition cursor-pointer ${
                          selected
                            ? 'bg-[#007aff]/12 dark:bg-[#007aff]/20 text-zinc-900 dark:text-white ring-1 ring-[#007aff]/35'
                            : 'hover:bg-black/5 dark:hover:bg-white/6 text-zinc-700 dark:text-zinc-200'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: acc.colorHex }}
                        />
                        <span className="flex-1 min-w-0">
                          <span className="block font-medium truncate">{acc.displayName}</span>
                          <span className="block text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate">
                            {acc.email}
                          </span>
                        </span>
                        <span
                          title={statusTitle}
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="p-2 border-t border-black/6 dark:border-white/8 shrink-0 space-y-1.5">
                  {onOpenAddAccount && (
                    <button
                      type="button"
                      onClick={onOpenAddAccount}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-dashed border-black/15 dark:border-white/20 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff] hover:text-[#007aff] hover:bg-[#007aff]/6 transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加邮箱账号</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMigrationMode('export');
                      setMigrationOpen(true);
                    }}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff] hover:text-[#007aff] hover:bg-[#007aff]/6 transition cursor-pointer"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                    <span>迁移账号（导出 / 导入）</span>
                  </button>
                </div>
              </div>

              {/* Right editor panel */}
              <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
                {renderAccountEditor()}
              </div>
            </div>
          ))}

        {tab === 'sync' && (
          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
            <div className="max-w-2xl mx-auto space-y-4">
              {/* Storage mode banner */}
              <div
                className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 ${
                  settings.remoteSync?.enabled
                    ? 'border-[#007aff]/30 bg-[#007aff]/8'
                    : 'border-black/8 dark:border-white/10 bg-zinc-50/80 dark:bg-zinc-800/40'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="font-medium flex items-center gap-1.5">
                    <Cloud
                      className={`w-4 h-4 shrink-0 ${
                        settings.remoteSync?.enabled ? 'text-[#007aff]' : 'text-zinc-500'
                      }`}
                    />
                    <span>
                      {settings.remoteSync?.enabled
                        ? '当前模式：远程目录端到端加密同步已启用'
                        : '当前模式：仅本地加密存储（默认）'}
                    </span>
                  </div>
                  <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    {settings.remoteSync?.enabled
                      ? `远程快照：${settings.remoteSync.serverUrl.replace(/\/+$/, '')}/${settings.remoteSync.remoteDir.replace(/^\/+|\/+$/g, '')}/openmail-sync-v1.enc`
                      : '未配置远程服务器时，所有账号凭据、AI API Key、常用联系人与摘要历史均默认加密保存在本地 SQLCipher 数据库与系统钥匙串中。'}
                  </p>
                  {settings.remoteSync?.lastSyncAt && (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      最近同步：{new Date(settings.remoteSync.lastSyncAt * 1000).toLocaleString()}
                      {settings.remoteSync.lastSyncStatus
                        ? ` · ${settings.remoteSync.lastSyncStatus}`
                        : ''}
                    </p>
                  )}
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 ${
                    settings.remoteSync?.enabled
                      ? 'bg-[#007aff]/15 text-[#007aff] dark:text-sky-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {settings.remoteSync?.enabled ? '多设备同步' : '本地加密'}
                </span>
              </div>

              {/* Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl border border-black/8 dark:border-white/10 cursor-pointer">
                  <div>
                    <div className="font-medium">启用远程目录同步</div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">
                      将加密快照同步至指定 WebDAV 服务器目录
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="启用远程目录同步"
                    checked={syncEnabled}
                    onChange={(e) => setSyncEnabled(e.target.checked)}
                  />
                </label>

                <label className="flex items-center justify-between gap-3 p-3 rounded-xl border border-black/8 dark:border-white/10 cursor-pointer">
                  <div>
                    <div className="font-medium">启动时自动拉取同步</div>
                    <div className="text-[11px] text-zinc-500 mt-0.5">
                      打开客户端时静默合并远程最新配置
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="启动时自动拉取同步"
                    checked={syncAutoPull}
                    onChange={(e) => setSyncAutoPull(e.target.checked)}
                  />
                </label>
              </div>

              {/* Server & directory fields */}
              <div className="space-y-3 p-4 rounded-xl border border-black/8 dark:border-white/10 bg-white dark:bg-zinc-900/60">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-zinc-500 mb-1">
                      远程服务器地址（WebDAV HTTP / HTTPS）
                    </label>
                    <input
                      type="text"
                      aria-label="远程服务器地址"
                      value={syncServerUrl}
                      onChange={(e) => setSyncServerUrl(e.target.value)}
                      placeholder="https://dav.jianguoyun.com/dav/ 或 http://你的服务器IP:8080/"
                      className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="block text-zinc-500 mb-1">远程同步目录</label>
                    <input
                      type="text"
                      aria-label="远程同步目录"
                      value={syncRemoteDir}
                      onChange={(e) => setSyncRemoteDir(e.target.value)}
                      placeholder="/openmail-sync"
                      className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-zinc-500 mb-1">服务器用户名（可选）</label>
                    <input
                      type="text"
                      aria-label="远程服务器用户名"
                      value={syncUsername}
                      onChange={(e) => setSyncUsername(e.target.value)}
                      placeholder="openmail 或坚果云邮箱"
                      className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                    />
                  </div>
                  <div>
                    <label className="flex items-center justify-between text-zinc-500 mb-1">
                      <span>服务器密码 / 应用密码</span>
                      {settings.remoteSync?.passwordConfigured && (
                        <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400">
                          已存钥匙串
                        </span>
                      )}
                    </label>
                    <div className="relative">
                      <input
                        type={showSyncPassword ? 'text' : 'password'}
                        aria-label="远程服务器密码"
                        value={syncPassword}
                        onChange={(e) => setSyncPassword(e.target.value)}
                        placeholder={
                          settings.remoteSync?.passwordConfigured
                            ? '已加密存入钥匙串，留空保持不变'
                            : '输入 WebDAV 密码或应用密码'
                        }
                        className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                      />
                      <button
                        type="button"
                        aria-label="切换显示服务器密码"
                        onClick={() => setShowSyncPassword((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        {showSyncPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="flex items-center justify-between text-zinc-500 mb-1">
                    <span>端到端同步加密口令（至少 6 位，所有设备填写相同口令）</span>
                    {settings.remoteSync?.passphraseConfigured && (
                      <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400">
                        已存钥匙串
                      </span>
                    )}
                  </label>
                  <div className="relative">
                    <input
                      type={showSyncPassphrase ? 'text' : 'password'}
                      aria-label="端到端同步加密口令"
                      value={syncPassphrase}
                      onChange={(e) => setSyncPassphrase(e.target.value)}
                      placeholder={
                        settings.remoteSync?.passphraseConfigured
                          ? '已加密存入钥匙串，留空保持不变'
                          : '本地 PBKDF2 + ChaCha20-Poly1305 加密后上传，服务器无法读取明文'
                      }
                      className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                    />
                    <button
                      type="button"
                      aria-label="切换显示加密口令"
                      onClick={() => setShowSyncPassphrase((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      {showSyncPassphrase ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="flex items-center justify-between text-zinc-500 mb-1">
                    <span>同步代理（可选，留空直连）</span>
                    {detectedSystemProxy && (
                      <button
                        type="button"
                        onClick={() => setSyncProxyUrl(detectedSystemProxy)}
                        className="text-[11px] text-[#007aff] hover:underline cursor-pointer"
                      >
                        填入系统代理 ({detectedSystemProxy})
                      </button>
                    )}
                  </label>
                  <input
                    type="text"
                    aria-label="远程同步代理地址"
                    value={syncProxyUrl}
                    onChange={(e) => setSyncProxyUrl(e.target.value)}
                    placeholder="如 http://127.0.0.1:7897 或 socks5://127.0.0.1:7897"
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>

              {/* Feedback banner */}
              {syncFeedback && (
                <div
                  className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                    syncFeedback.kind === 'ok'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {syncFeedback.kind === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className="break-words">{syncFeedback.text}</div>
                    {syncTestResult && (
                      <div className="text-[11px] opacity-80 font-mono break-all">
                        目标文件：{syncTestResult.remoteFileUrl}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleRemoteSyncTest()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 font-medium cursor-pointer"
                  >
                    {syncBusy === 'test' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                    <span>测试连接</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleRemoteSyncSave()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 font-medium cursor-pointer"
                  >
                    {syncBusy === 'save' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>保存配置</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleRemoteSyncClear()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>清除远程配置</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleRemoteSyncPush()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white font-medium cursor-pointer"
                  >
                    {syncBusy === 'push' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    <span>上传加密同步</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncBusy !== null}
                    onClick={() => void handleRemoteSyncPull()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-medium cursor-pointer"
                  >
                    {syncBusy === 'pull' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudDownload className="w-3.5 h-3.5" />
                    )}
                    <span>从远程拉取同步</span>
                  </button>
                </div>
              </div>

              {/* Offline encrypted account migration */}
              <div className="p-3.5 rounded-xl border border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-800/40 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium flex items-center gap-1.5">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-[#007aff]" />
                    <span>本地离线迁移（无需远程服务器）</span>
                  </div>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    导出加密账号文件（`.openmail.json`）后，直接拷贝到另一台 openMail 客户端导入。
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setMigrationMode('export');
                      setMigrationOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/5 dark:hover:bg-white/10 font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出账号文件</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMigrationMode('import');
                      setMigrationOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#007aff] text-white hover:bg-[#0066d6] font-medium cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>导入账号文件</span>
                  </button>
                </div>
              </div>

              {/* Collapsible setup guide */}
              <div className="rounded-xl border border-black/8 dark:border-white/10 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setSyncGuideOpen((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-left bg-zinc-50/70 dark:bg-zinc-800/40 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/70 cursor-pointer"
                >
                  <span className="font-medium text-zinc-700 dark:text-zinc-200">
                    兼容服务与自建 VPS 快速部署指引
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-zinc-400 transition-transform ${
                      syncGuideOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {syncGuideOpen && (
                  <div className="p-3.5 space-y-2 text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed bg-white dark:bg-zinc-900/40">
                    <p>
                      · 支持 <strong>坚果云</strong>、<strong>Nextcloud</strong>、<strong>Alist / OpenList</strong>、<strong>群晖 / 飞牛 / 威联通 NAS</strong> 及任意标准 WebDAV 服务。
                    </p>
                    <p>
                      · 在自己的 Linux VPS（如 RackNerd）上可一行命令快速开启 WebDAV 目录服务：
                    </p>
                    <pre className="p-2 rounded-lg bg-zinc-900 text-zinc-100 font-mono text-[10.5px] overflow-x-auto select-text">
                      rclone serve webdav /data/openmail-sync --addr :8080 --user openmail --pass 你的密码
                    </pre>
                    <p>
                      · 同步内容涵盖：已绑定邮箱账号与加密授权凭据、AI 厂商与 API Key、常用联系人、AI 摘要历史及外观偏好（本机窗口尺寸与安全锁 PIN 保持独立）。
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left AI vendor rail */}
            <div className="w-56 shrink-0 border-r border-black/8 dark:border-white/10 bg-zinc-50/75 dark:bg-zinc-950/40 flex flex-col">
              <div className="px-3 py-2.5 border-b border-black/6 dark:border-white/8 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 shrink-0">
                AI 厂商预设 ({AI_PROVIDER_PRESETS.length})
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-2 space-y-1">
                {AI_PROVIDER_PRESETS.map((preset) => {
                  const cfg = settings.aiProviders.find((p) => p.id === preset.id);
                  const isActive = settings.activeAiProviderId === preset.id;
                  const selected = preset.id === selectedAiPreset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setSelectedAiId(preset.id)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-left transition cursor-pointer ${
                        selected
                          ? 'bg-[#007aff]/12 dark:bg-[#007aff]/20 text-zinc-900 dark:text-white ring-1 ring-[#007aff]/35'
                          : 'hover:bg-black/5 dark:hover:bg-white/6 text-zinc-700 dark:text-zinc-200'
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: preset.badgeColor }}
                      />
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-1.5">
                          <span className="font-medium truncate">{preset.shortName}</span>
                          {isActive && (
                            <span className="px-1 py-0.2 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-medium shrink-0">
                              默认
                            </span>
                          )}
                        </span>
                        <span className="block text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate">
                          {cfg?.model || preset.defaultModel}
                        </span>
                      </span>
                      <span
                        title={cfg?.apiKeyConfigured ? '已配置 API Key' : '未配置'}
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          cfg?.apiKeyConfigured ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>
              <div className="p-2.5 border-t border-black/6 dark:border-white/8 text-[10.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed shrink-0">
                API Key 仅加密存于系统钥匙串（Keyring / DPAPI），绝不明文写入数据库。
              </div>
            </div>

            {/* Right AI vendor configuration */}
            <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
              <div className="space-y-4 max-w-xl">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: selectedAiPreset.badgeColor }}
                      />
                      <h4 className="text-sm font-semibold truncate">{selectedAiPreset.name}</h4>
                      {savedAiConfig?.apiKeyConfigured && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-medium">
                          已存 Key
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      {selectedAiPreset.regionHint}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void handleSetActiveAiProvider(
                          settings.activeAiProviderId === selectedAiPreset.id
                            ? null
                            : selectedAiPreset.id,
                        )
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                        settings.activeAiProviderId === selectedAiPreset.id
                          ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                          : 'border-black/10 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff]/50 hover:text-[#007aff]'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>
                        {settings.activeAiProviderId === selectedAiPreset.id
                          ? '当前默认 AI'
                          : '设为默认 AI'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* API Key */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                    <label className="text-zinc-500 flex items-center gap-1">
                      <Key className="w-3.5 h-3.5" />
                      <span>API Key（留空保持不变）</span>
                    </label>
                    <div className="flex items-center gap-3">
                      {savedAiConfig?.apiKeyConfigured && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteAiKey()}
                          className="text-[11px] text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                        >
                          清除已存 Key
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleOpenExternal(selectedAiPreset.apiKeyUrl)}
                        className="inline-flex items-center gap-1 text-[11px] text-[#007aff] hover:underline cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>前往获取 API Key</span>
                      </button>
                    </div>
                  </div>
                  <div className="relative">
                    <input
                      type={showAiApiKey ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={aiApiKeyInput}
                      onChange={(e) => setAiApiKeyInput(e.target.value)}
                      placeholder={
                        savedAiConfig?.apiKeyConfigured
                          ? `已加密存储 (${savedAiConfig.apiKeyPreview ?? '••••'})，留空保持不变`
                          : `粘贴 ${selectedAiPreset.shortName} API Key（sk-...）`
                      }
                      className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAiApiKey((v) => !v)}
                      aria-label={showAiApiKey ? '隐藏 API Key' : '显示 API Key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      {showAiApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>

                {/* Base URL */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-zinc-500">API Base URL（OpenAI 兼容）</label>
                    <button
                      type="button"
                      onClick={() => setAiBaseUrlInput(selectedAiPreset.defaultBaseUrl)}
                      className="text-[11px] text-[#007aff] hover:underline cursor-pointer"
                    >
                      恢复默认地址
                    </button>
                  </div>
                  <input
                    type="text"
                    value={aiBaseUrlInput}
                    onChange={(e) => setAiBaseUrlInput(e.target.value)}
                    placeholder={selectedAiPreset.defaultBaseUrl}
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800 font-mono text-[11.5px]"
                  />
                </div>

                {/* Model name + suggestions */}
                <div className="space-y-1.5">
                  <label className="block text-zinc-500">模型名称</label>
                  <input
                    type="text"
                    value={aiModelInput}
                    onChange={(e) => setAiModelInput(e.target.value)}
                    placeholder={selectedAiPreset.defaultModel}
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800 font-mono text-[11.5px]"
                  />
                  <div className="flex items-center flex-wrap gap-1.5">
                    {selectedAiPreset.suggestedModels.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setAiModelInput(m)}
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-mono border transition cursor-pointer ${
                          aiModelInput.trim() === m
                            ? 'bg-[#007aff]/12 border-[#007aff]/35 text-[#007aff]'
                            : 'bg-zinc-50 dark:bg-zinc-800 border-black/10 dark:border-white/10 text-zinc-600 dark:text-zinc-300 hover:border-[#007aff]/40'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Proxy */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                    <label className="flex items-center gap-1 text-zinc-500">
                      <Globe className="w-3.5 h-3.5" />
                      <span>请求代理</span>
                    </label>
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setAiProxyInput('direct')}
                        className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        直连
                      </button>
                      <button
                        type="button"
                        onClick={() => setAiProxyInput('system')}
                        className="text-[#007aff] hover:underline cursor-pointer"
                      >
                        跟随系统
                      </button>
                      {detectedSystemProxy && (
                        <button
                          type="button"
                          onClick={() => setAiProxyInput(detectedSystemProxy)}
                          className="text-[#007aff] hover:underline cursor-pointer"
                        >
                          填入 {detectedSystemProxy}
                        </button>
                      )}
                      {aiProxyInput && (
                        <button
                          type="button"
                          onClick={() => setAiProxyInput('')}
                          className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:underline cursor-pointer"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="text"
                    value={aiProxyInput}
                    onChange={(e) => setAiProxyInput(e.target.value)}
                    placeholder="direct（国内直连）、system（跟随系统），或 http://127.0.0.1:7897"
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>

                {aiErrorMsg && (
                  <div className="p-2.5 rounded-xl bg-rose-500/12 border border-rose-500/25 text-rose-600 dark:text-rose-300 leading-relaxed">
                    {aiErrorMsg}
                  </div>
                )}

                {aiTestResult && (
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-800 dark:text-emerald-200 space-y-0.5">
                    <div className="font-medium flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        连接成功 · {aiTestResult.model} ({aiTestResult.latencyMs}ms)
                      </span>
                    </div>
                    <div className="text-[11px] opacity-85">回复预览：{aiTestResult.replyPreview}</div>
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    disabled={aiTesting || aiSaving}
                    onClick={() => void handleTestAiProvider()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 cursor-pointer"
                  >
                    {aiTesting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#007aff]" />
                    ) : (
                      <Activity className="w-3.5 h-3.5 text-[#007aff]" />
                    )}
                    <span>{aiTesting ? '测试中...' : '测试连接'}</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={aiSaving || aiTesting}
                      onClick={() => void handleSaveAiProvider(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 cursor-pointer"
                    >
                      {aiSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>保存并设为默认</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'oauth' && (
          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5">
            <div className="max-w-2xl mx-auto space-y-3">
              <div className="p-3 rounded-xl bg-sky-500/8 border border-sky-500/20 text-sky-900 dark:text-sky-200 leading-relaxed space-y-2">
                <p>
                  为保证代码库不包含硬编码密钥，Google Desktop OAuth 2.0 凭据支持从构建环境变量（`OPENMAIL_GMAIL_CLIENT_ID`）或本地 `.env.local` 读取，也可在此手动配置并加密存入本地 Keyring。
                </p>
                <button
                  type="button"
                  onClick={() =>
                    void handleOpenExternal('https://console.cloud.google.com/apis/credentials')
                  }
                  className="inline-flex items-center gap-1 text-[#007aff] hover:underline font-medium cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>打开 Google Cloud Console 创建桌面端 OAuth 凭据</span>
                </button>
              </div>

              <div className="text-zinc-500">
                当前状态：
                {settings.gmailClientIdConfigured
                  ? `已配置 (${settings.gmailClientIdPreview ?? '环境预设'})`
                  : '未配置'}
              </div>

              <div>
                <label className="flex items-center gap-1 text-zinc-500 mb-1">
                  <Key className="w-3.5 h-3.5" />
                  <span>Google OAuth Client ID</span>
                </label>
                <input
                  type="text"
                  value={gmailClientId}
                  onChange={(e) => setGmailClientId(e.target.value)}
                  placeholder="xxxxx.apps.googleusercontent.com"
                  className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>

              <div>
                <label className="block text-zinc-500 mb-1">Google OAuth Client Secret（Desktop 类型按需填写）</label>
                <input
                  type="password"
                  value={gmailClientSecret}
                  onChange={(e) => setGmailClientSecret(e.target.value)}
                  placeholder="可选，存入本地系统钥匙串"
                  className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleSaveGmailClient()}
                  className="px-4 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] cursor-pointer"
                >
                  加密保存至 Keyring
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <AccountMigrationModal
        open={migrationOpen}
        initialMode={migrationMode}
        onClose={() => setMigrationOpen(false)}
        onImported={async () => {
          const fresh = await mailApi.getSettings();
          useMailStore.setState({ settings: fresh });
          await refreshData();
        }}
      />
    </div>
  );
}
