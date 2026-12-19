import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  Key,
  KeyRound,
  Loader2,
  Shield,
  X,
} from 'lucide-react';
import { PROVIDER_PRESETS } from '../../data/demoSeed';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type { MailProvider } from '../../types/mail';
import { openExternalUrl } from '../../utils/accountDiagnostics';
import { AccountColorPicker } from '../common/AccountColorPicker';

type GmailAuthMode = 'oauth2' | 'app_password';

interface AccountWizardModalProps {
  open: boolean;
  onClose: () => void;
}

const PROVIDER_COLOR_MAP: Record<MailProvider, string> = {
  gmail: '#3b82f6',
  icloud: '#007aff',
  netease163: '#e11d48',
  qq: '#10b981',
  custom: '#8b5cf6',
};

export function AccountWizardModal({ open, onClose }: AccountWizardModalProps) {
  const { settings, updateSettings, refreshData, showToast } = useMailStore();

  const [provider, setProvider] = useState<MailProvider>('netease163');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [imapHost, setImapHost] = useState('imap.163.com');
  const [imapPort, setImapPort] = useState(993);
  const [smtpHost, setSmtpHost] = useState('smtp.163.com');
  const [smtpPort, setSmtpPort] = useState(465);
  const [proxyUrl, setProxyUrl] = useState('');
  const [autoAppendSent, setAutoAppendSent] = useState(true);
  const [signature, setSignature] = useState('Sent from openMail');
  const [colorHex, setColorHex] = useState('#e11d48');
  const [gmailAuthMode, setGmailAuthMode] = useState<GmailAuthMode>('oauth2');
  const [gmailClientId, setGmailClientId] = useState('');
  const [gmailClientSecret, setGmailClientSecret] = useState('');
  const [showOAuthConfig, setShowOAuthConfig] = useState(false);
  const [savingOAuthClient, setSavingOAuthClient] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [detectedSystemProxy, setDetectedSystemProxy] = useState<string | null>(null);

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

  const resetFormForProvider = useCallback((targetProvider: MailProvider) => {
    const preset =
      PROVIDER_PRESETS.find((x) => x.provider === targetProvider) ?? PROVIDER_PRESETS[2];
    setProvider(targetProvider);
    setDisplayName('');
    setEmail('');
    setPassword('');
    setShowPassword(false);
    setImapHost(preset.imapHost);
    setImapPort(preset.imapPort);
    setSmtpHost(preset.smtpHost);
    setSmtpPort(preset.smtpPort);
    setAutoAppendSent(preset.autoAppendSent);
    // Keep proxy blank by default so users on TUN/direct network do not hit a dead 127.0.0.1:7890
    setProxyUrl('');
    setSignature('Sent from openMail');
    setColorHex(PROVIDER_COLOR_MAP[targetProvider] ?? '#007aff');
    setGmailAuthMode('oauth2');
    setGmailClientId('');
    setGmailClientSecret('');
    setShowOAuthConfig(false);
    setErrorMsg(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open) {
      resetFormForProvider('netease163');
    }
  }, [open, resetFormForProvider]);

  if (!open) return null;

  const currentPreset =
    PROVIDER_PRESETS.find((p) => p.provider === provider) ?? PROVIDER_PRESETS[2];

  const handleSelectProvider = (p: MailProvider) => {
    resetFormForProvider(p);
  };

  const handleOpenExternal = async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const persistInlineGmailClient = async () => {
    const cleanId = gmailClientId.trim();
    if (!cleanId) {
      throw new Error('请填写 Google OAuth Client ID');
    }
    const updated = await mailApi.saveGmailOAuthClient(cleanId, gmailClientSecret.trim());
    useMailStore.setState({ settings: updated });
    setGmailClientId('');
    setGmailClientSecret('');
    setShowOAuthConfig(false);
    return updated;
  };

  const handleSaveInlineGmailClient = async () => {
    setErrorMsg(null);
    setSavingOAuthClient(true);
    try {
      await persistInlineGmailClient();
      showToast('Gmail OAuth2 Client 凭据已安全存入系统钥匙串');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingOAuthClient(false);
    }
  };

  const isGmailOAuthFlow = provider === 'gmail' && gmailAuthMode === 'oauth2';
  const isOAuthReadyToLaunch =
    settings.gmailClientIdConfigured || gmailClientId.trim().length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      // 如果当前处于 Demo 模式且正在接入真实账号，自动切换到真实模式以便写入 SQLCipher/Keyring
      const useRealBackend =
        !settings.demoMode || password.trim().length > 0 || isGmailOAuthFlow;
      const targetDemoMode = !useRealBackend;

      if (settings.demoMode && useRealBackend) {
        await updateSettings({ demoMode: false });
      }

      if (isGmailOAuthFlow) {
        let clientReady = settings.gmailClientIdConfigured;
        if (gmailClientId.trim()) {
          const updated = await persistInlineGmailClient();
          clientReady = updated.gmailClientIdConfigured;
        }
        if (!clientReady) {
          throw new Error(
            '未检测到 Gmail OAuth Client ID。请先在上方填写您的 Google 桌面端 OAuth Client ID，或切换为「应用专用密码」登录。',
          );
        }
        await mailApi.accountStartGmailOAuth(targetDemoMode, proxyUrl.trim() || null);
        showToast('Gmail OAuth 2.0 授权成功并已加密保存');
      } else {
        const cleanPassword =
          provider === 'gmail' ? password.replace(/\s+/g, '') : password.trim();
        if (!email.trim() || !cleanPassword) {
          throw new Error('请填写完整的邮箱地址与客户端授权码 / 应用专用密码');
        }
        await mailApi.accountAddAppPassword(
          {
            displayName: displayName.trim() || email.trim().split('@')[0],
            email: email.trim(),
            provider,
            password: cleanPassword,
            imapHost: imapHost.trim(),
            imapPort: Number(imapPort),
            smtpHost: smtpHost.trim(),
            smtpPort: Number(smtpPort),
            proxyUrl: proxyUrl.trim() || null,
            autoAppendSent,
            signature,
            colorHex,
          },
          targetDemoMode,
        );
        showToast(`已成功接入 ${email.trim()}（凭证已加密写入密钥库）`);
      }

      resetFormForProvider('netease163');
      await refreshData();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#007aff]" />
            <h3 className="text-sm font-semibold">添加邮箱账号（预设与独立代理向导）</h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 border border-black/10 dark:border-white/12 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
              Esc
            </kbd>
            <button
              type="button"
              aria-label="关闭添加账号窗口"
              title="关闭 (Esc)"
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          autoComplete="off"
          className="p-5 space-y-4 max-h-[82vh] overflow-y-auto mac-scrollbar text-xs"
        >
          {/* Provider selector */}
          <div className="grid grid-cols-5 gap-1.5">
            {PROVIDER_PRESETS.map((p) => (
              <button
                key={p.provider}
                type="button"
                onClick={() => handleSelectProvider(p.provider)}
                className={`px-2 py-2 rounded-xl border text-center font-medium transition cursor-pointer ${
                  provider === p.provider
                    ? 'bg-[#007aff] text-white border-transparent'
                    : 'bg-zinc-50 dark:bg-zinc-800 border-black/8 dark:border-white/10 hover:border-[#007aff]/50'
                }`}
              >
                {p.label.split(' ')[0]}
              </button>
            ))}
          </div>

          <div className="p-3 rounded-xl bg-sky-500/8 border border-sky-500/20 text-sky-900 dark:text-sky-200 leading-relaxed">
            {currentPreset.note}
          </div>

          {provider === 'gmail' && (
            <div className="flex items-center gap-1 p-1 rounded-xl bg-black/5 dark:bg-white/8">
              {[
                { id: 'oauth2' as const, label: 'OAuth 2.0 一键浏览器授权（推荐）' },
                { id: 'app_password' as const, label: 'Google 应用专用密码 (16位)' },
              ].map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setGmailAuthMode(mode.id);
                    setErrorMsg(null);
                  }}
                  className={`flex-1 py-1.5 px-2.5 rounded-lg font-medium transition cursor-pointer ${
                    gmailAuthMode === mode.id
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white shadow-xs'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          )}

          {isGmailOAuthFlow ? (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/80 border border-black/6 dark:border-white/8 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium flex items-center gap-1.5">
                    <Shield
                      className={`w-3.5 h-3.5 ${
                        settings.gmailClientIdConfigured ? 'text-emerald-500' : 'text-amber-500'
                      }`}
                    />
                    <span>
                      {settings.gmailClientIdConfigured
                        ? `本地回环 OAuth 2.0 已就绪 (${settings.gmailClientIdPreview ?? '已配置'})`
                        : '当前构建未内置 Google OAuth Client ID'}
                    </span>
                  </div>
                  {settings.gmailClientIdConfigured && (
                    <button
                      type="button"
                      onClick={() => setShowOAuthConfig((v) => !v)}
                      className="inline-flex items-center gap-0.5 text-[11px] text-[#007aff] hover:underline cursor-pointer shrink-0"
                    >
                      <span>{showOAuthConfig ? '收起凭据' : '自定义 Client ID'}</span>
                      <ChevronDown
                        className={`w-3 h-3 transition-transform ${showOAuthConfig ? 'rotate-180' : ''}`}
                      />
                    </button>
                  )}
                </div>

                <p className="text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {settings.gmailClientIdConfigured
                    ? '点击下方按钮将打开系统浏览器完成 Google 登录，授权您自己的 Gmail 邮箱；Token 将直接加密存入系统钥匙串，过期前 5 分钟静默续期。'
                    : '由于开源客户端不内置公共 Google OAuth 密钥，无法直接跳过配置发起网页授权。您可按下方 3 步免费申请桌面端 Client ID，或直接使用「16 位应用专用密码」零配置连接。'}
                </p>

                {!settings.gmailClientIdConfigured && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenExternal('https://console.cloud.google.com/apis/credentials')
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#007aff]/10 text-[#007aff] hover:bg-[#007aff]/18 font-medium cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>打开 Google Cloud 创建凭据</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGmailAuthMode('app_password');
                        setErrorMsg(null);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/10 font-medium cursor-pointer"
                    >
                      <span>改用 16 位应用专用密码（免配置直连）</span>
                    </button>
                  </div>
                )}

                {(!settings.gmailClientIdConfigured || showOAuthConfig) && (
                  <div className="pt-2 border-t border-black/6 dark:border-white/10 space-y-2.5">
                    {!settings.gmailClientIdConfigured && (
                      <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <li>在 Google Cloud 控制台点击「创建凭据 → OAuth 客户端 ID」</li>
                        <li>应用类型选择「桌面应用 (Desktop app)」（支持本地回环无需配置回调域名）</li>
                        <li>将生成的 Client ID（及可选 Client Secret）粘贴到下方，即可一键打开浏览器授权</li>
                      </ol>
                    )}
                    <div>
                      <label className="flex items-center gap-1 text-zinc-500 mb-1">
                        <Key className="w-3 h-3" />
                        <span>Google Desktop OAuth Client ID *</span>
                      </label>
                      <input
                        type="text"
                        autoComplete="off"
                        value={gmailClientId}
                        onChange={(e) => setGmailClientId(e.target.value)}
                        placeholder="xxxxx.apps.googleusercontent.com"
                        className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                      />
                    </div>
                    <div>
                      <label className="block text-zinc-500 mb-1">
                        Client Secret（桌面端应用建议填写，仅加密存入本机钥匙串）
                      </label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={gmailClientSecret}
                        onChange={(e) => setGmailClientSecret(e.target.value)}
                        placeholder="GOCSPX-..."
                        className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400">
                        只需填写 Google Cloud「桌面应用」凭据，不绑定个人账号
                      </span>
                      <button
                        type="button"
                        disabled={savingOAuthClient || !gmailClientId.trim()}
                        onClick={() => void handleSaveInlineGmailClient()}
                        className="px-2.5 py-1 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        {savingOAuthClient ? '保存中…' : '仅保存至钥匙串'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                  <label className="text-zinc-500">
                    独立代理 URL（留空自动识别系统代理，也可指定 system / socks5:// / http://）
                  </label>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setProxyUrl('system')}
                      className="text-[#007aff] hover:underline cursor-pointer"
                    >
                      跟随系统
                    </button>
                    {detectedSystemProxy && (
                      <button
                        type="button"
                        onClick={() => setProxyUrl(detectedSystemProxy)}
                        className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                      >
                        填入 {detectedSystemProxy}
                      </button>
                    )}
                    {proxyUrl && (
                      <button
                        type="button"
                        onClick={() => setProxyUrl('')}
                        className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="text"
                  autoComplete="off"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="留空自动（Gmail 优先系统代理），或 127.0.0.1:端口"
                  className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>
            </div>
          ) : (
            <>
              {provider === 'gmail' && (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-800/80 border border-black/6 dark:border-white/8">
                  <span className="text-zinc-500 dark:text-zinc-400">
                    需先在 Google 账号安全设置开启两步验证，再生成 16 位应用专用密码（支持含空格直接粘贴）。
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void handleOpenExternal('https://myaccount.google.com/apppasswords')
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#007aff]/10 text-[#007aff] hover:bg-[#007aff]/18 font-medium shrink-0 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>生成应用专用密码</span>
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-zinc-500 mb-1">显示名称</label>
                  <input
                    type="text"
                    autoComplete="off"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="例如：网易主号"
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">邮箱地址 *</label>
                  <input
                    type="email"
                    required
                    autoComplete="off"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={
                      provider === 'gmail'
                        ? 'name@gmail.com'
                        : provider === 'qq'
                          ? 'name@qq.com'
                          : provider === 'icloud'
                            ? 'name@icloud.com'
                            : 'name@163.com'
                    }
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>

              <div>
                <label className="block text-zinc-500 mb-1">
                  {provider === 'gmail'
                    ? 'Google 16 位应用专用密码 *（需开启两步验证，加密写入 Keyring）'
                    : '客户端授权码 / 应用专用密码 *（写入 Keyring，绝不明文落盘）'}
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      provider === 'gmail'
                        ? '输入 Google 账号生成的 16 位应用专用密码'
                        : '输入 16 位授权码或 Apple 应用专用密码'
                    }
                    className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? '隐藏授权码' : '显示授权码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div className="col-span-3">
                  <label className="block text-zinc-500 mb-1">IMAP 服务器</label>
                  <input
                    type="text"
                    autoComplete="off"
                    value={imapHost}
                    onChange={(e) => setImapHost(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">IMAP 端口</label>
                  <input
                    type="number"
                    value={imapPort}
                    onChange={(e) => setImapPort(Number(e.target.value))}
                    className="w-full h-9 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div className="col-span-3">
                  <label className="block text-zinc-500 mb-1">SMTP 服务器</label>
                  <input
                    type="text"
                    autoComplete="off"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">SMTP 端口</label>
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(Number(e.target.value))}
                    className="w-full h-9 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
                    <label className="text-zinc-500">独立代理（可选）</label>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setProxyUrl('system')}
                        className="text-[#007aff] hover:underline cursor-pointer"
                      >
                        跟随系统
                      </button>
                      {detectedSystemProxy && (
                        <button
                          type="button"
                          onClick={() => setProxyUrl(detectedSystemProxy)}
                          className="text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                        >
                          填入 {detectedSystemProxy}
                        </button>
                      )}
                      {proxyUrl && (
                        <button
                          type="button"
                          onClick={() => setProxyUrl('')}
                          className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    type="text"
                    autoComplete="off"
                    value={proxyUrl}
                    onChange={(e) => setProxyUrl(e.target.value)}
                    placeholder="留空自动（Gmail 优先系统代理），或 127.0.0.1:端口"
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1.5">账号标识色（支持颜色盘自定义）</label>
                  <AccountColorPicker value={colorHex} onChange={setColorHex} />
                </div>
              </div>

              <div>
                <label className="block text-zinc-500 mb-1">默认发信签名档</label>
                <textarea
                  rows={2}
                  value={signature}
                  onChange={(e) => setSignature(e.target.value)}
                  className="w-full p-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAppendSent}
                  onChange={(e) => setAutoAppendSent(e.target.checked)}
                />
                <span>发信后校验并自动补写已发送文件夹（163 / QQ 推荐开启）</span>
              </label>
            </>
          )}

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/25 text-rose-600 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-black/6 dark:border-white/8">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || (isGmailOAuthFlow && !isOAuthReadyToLaunch)}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isGmailOAuthFlow
                  ? !isOAuthReadyToLaunch
                    ? '请先填写 Client ID 或切换应用专用密码'
                    : gmailClientId.trim()
                      ? '保存凭据并打开浏览器授权'
                      : '打开浏览器发起 OAuth2 授权'
                  : '连接并加密保存'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
