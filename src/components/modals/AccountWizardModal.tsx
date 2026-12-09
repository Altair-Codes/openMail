import { useState } from 'react';
import { CheckCircle2, ChevronDown, Key, KeyRound, Loader2, Shield, X } from 'lucide-react';
import { PROVIDER_PRESETS } from '../../data/demoSeed';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type { MailProvider } from '../../types/mail';

type GmailAuthMode = 'oauth2' | 'app_password';

interface AccountWizardModalProps {
  open: boolean;
  onClose: () => void;
}

const COLORS = ['#007aff', '#3b82f6', '#e11d48', '#10b981', '#8b5cf6', '#f59e0b'];

export function AccountWizardModal({ open, onClose }: AccountWizardModalProps) {
  const { settings, updateSettings, refreshData, showToast } = useMailStore();

  const [provider, setProvider] = useState<MailProvider>('netease163');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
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

  if (!open) return null;

  const currentPreset = PROVIDER_PRESETS.find((p) => p.provider === provider) ?? PROVIDER_PRESETS[2];

  const handleSelectProvider = (p: MailProvider) => {
    setProvider(p);
    setErrorMsg(null);
    if (p === 'gmail') {
      setGmailAuthMode('oauth2');
    }
    const preset = PROVIDER_PRESETS.find((x) => x.provider === p);
    if (!preset) return;
    setImapHost(preset.imapHost);
    setImapPort(preset.imapPort);
    setSmtpHost(preset.smtpHost);
    setSmtpPort(preset.smtpPort);
    setAutoAppendSent(preset.autoAppendSent);
    setProxyUrl(preset.recommendProxy ? 'socks5://127.0.0.1:7890' : '');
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      // 如果当前处于 Demo 模式且正在接入真实账号，自动切换到真实模式以便写入 SQLCipher/Keyring
      const useRealBackend = !settings.demoMode || password.trim().length > 0 || isGmailOAuthFlow;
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
        if (!email.trim() || !password.trim()) {
          throw new Error('请填写完整的邮箱地址与客户端授权码 / 应用专用密码');
        }
        await mailApi.accountAddAppPassword(
          {
            displayName: displayName.trim() || email.split('@')[0],
            email: email.trim(),
            provider,
            password: password.trim(),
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

      await refreshData();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#007aff]" />
            <h3 className="text-sm font-semibold">添加邮箱账号（预设与独立代理向导）</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 max-h-[82vh] overflow-y-auto mac-scrollbar text-xs">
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
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-800/80 border border-black/6 dark:border-white/8 space-y-2">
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
                    : '为保持开源仓库零私密配置，未内置公共 OAuth Client ID。请填写一次桌面端 Client ID，或直接切换上方「Google 应用专用密码」零配置连接。'}
                </p>

                {(!settings.gmailClientIdConfigured || showOAuthConfig) && (
                  <div className="pt-2 border-t border-black/6 dark:border-white/10 space-y-2.5">
                    <div>
                      <label className="flex items-center gap-1 text-zinc-500 mb-1">
                        <Key className="w-3 h-3" />
                        <span>Google Desktop OAuth Client ID *</span>
                      </label>
                      <input
                        type="text"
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
                <label className="block text-zinc-500 mb-1">独立代理 URL（国内建议开启，如 socks5://127.0.0.1:7890）</label>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="socks5://127.0.0.1:7890 或 http://127.0.0.1:7890"
                  className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-zinc-500 mb-1">显示名称</label>
                  <input
                    type="text"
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
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={
                    provider === 'gmail' ? 'name@gmail.com' : 'name@163.com'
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
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  provider === 'gmail'
                    ? '输入 Google 账号生成的 16 位应用专用密码'
                    : '输入 16 位授权码或 Apple 应用专用密码'
                }
                  className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                />
              </div>

              <div className="grid grid-cols-4 gap-2">
                <div className="col-span-3">
                  <label className="block text-zinc-500 mb-1">IMAP 服务器</label>
                  <input
                    type="text"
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
                  <label className="block text-zinc-500 mb-1">独立代理（可选）</label>
                  <input
                    type="text"
                    value={proxyUrl}
                    onChange={(e) => setProxyUrl(e.target.value)}
                    placeholder="留空直连，或 socks5://127.0.0.1:7890"
                    className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                  />
                </div>
                <div>
                  <label className="block text-zinc-500 mb-1">账号标识色</label>
                  <div className="flex items-center gap-2 h-9">
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setColorHex(c)}
                        style={{ backgroundColor: c }}
                        className={`w-5 h-5 rounded-full cursor-pointer transition ${
                          colorHex === c ? 'ring-2 ring-offset-2 ring-[#007aff]' : 'opacity-70'
                        }`}
                      />
                    ))}
                  </div>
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
              disabled={submitting}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] text-white font-medium disabled:opacity-50 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isGmailOAuthFlow
                  ? gmailClientId.trim()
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
