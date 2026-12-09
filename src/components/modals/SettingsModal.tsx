import { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Globe,
  Key,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type { AccountSummary, HealthReport } from '../../types/mail';

interface SettingsModalProps {
  open: boolean;
  initialAccount: AccountSummary | null;
  onClose: () => void;
}

export function SettingsModal({ open, initialAccount, onClose }: SettingsModalProps) {
  const {
    settings,
    accounts,
    updateSettings,
    setThemeWithTransition,
    setDemoMode,
    refreshData,
    showToast,
  } = useMailStore();

  const [tab, setTab] = useState<'general' | 'accounts' | 'oauth'>(
    initialAccount ? 'accounts' : 'general',
  );
  const [selectedAccId, setSelectedAccId] = useState<string>(
    initialAccount?.id ?? accounts[0]?.id ?? '',
  );
  const [proxyInput, setProxyInput] = useState('');
  const [signatureInput, setSignatureInput] = useState('');
  const [healthReport, setHealthReport] = useState<HealthReport | null>(null);
  const [testing, setTesting] = useState(false);

  const [gmailClientId, setGmailClientId] = useState('');
  const [gmailClientSecret, setGmailClientSecret] = useState('');

  useEffect(() => {
    if (initialAccount) {
      setTab('accounts');
      setSelectedAccId(initialAccount.id);
    }
  }, [initialAccount]);

  useEffect(() => {
    const acc = accounts.find((a) => a.id === selectedAccId) ?? accounts[0];
    if (acc) {
      setSelectedAccId(acc.id);
      setProxyInput(acc.proxyUrl ?? '');
      setSignatureInput(acc.signature ?? '');
      setHealthReport(null);
    }
  }, [selectedAccId, accounts]);

  if (!open) return null;

  const activeAccount = accounts.find((a) => a.id === selectedAccId) ?? null;

  const handleSaveAccountConfig = async () => {
    if (!activeAccount) return;
    await mailApi.accountUpdateProxy(
      activeAccount.id,
      proxyInput.trim() || null,
      settings.demoMode,
    );
    await mailApi.accountUpdateSignature(
      activeAccount.id,
      signatureInput,
      settings.demoMode,
    );
    await refreshData();
    showToast('已更新代理与签名档配置');
  };

  const handleTestAccount = async () => {
    if (!activeAccount) return;
    setTesting(true);
    try {
      const report = await mailApi.accountTestConnection(
        activeAccount.id,
        settings.demoMode,
      );
      setHealthReport(report);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!activeAccount) return;
    await mailApi.accountDelete(activeAccount.id, settings.demoMode);
    await refreshData();
    showToast(`已移除账号 ${activeAccount.email}`);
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden text-xs">
        <div className="px-5 py-3.5 border-b border-black/8 dark:border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <h3 className="text-sm font-semibold">系统设置与账户维护</h3>
            <div className="flex items-center gap-1 bg-black/5 dark:bg-white/8 p-0.5 rounded-lg">
              {[
                { id: 'general', label: '外观与沙盒' },
                { id: 'accounts', label: '账号代理与体检' },
                { id: 'oauth', label: 'Gmail OAuth2' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id as typeof tab)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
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
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 max-h-[75vh] overflow-y-auto mac-scrollbar space-y-4">
          {tab === 'general' && (
            <div className="space-y-4">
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

              <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/8 flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="font-medium flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-amber-600" />
                    <span>内置 6 账号 Demo 演示沙盒</span>
                  </div>
                  <p className="text-zinc-500 dark:text-zinc-400">
                    开启时展示 6 个覆盖 iCloud / 163 / QQ / Gmail 的模拟账号；关闭后切换为本地 SQLCipher 加密数据库与真实 Keyring 凭据。
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.demoMode}
                  onChange={(e) => void setDemoMode(e.target.checked)}
                />
              </div>
            </div>
          )}

          {tab === 'accounts' && (
            <div className="space-y-4">
              {accounts.length === 0 ? (
                <div className="text-center py-8 text-zinc-400">当前模式下暂无账号</div>
              ) : (
                <>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {accounts.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        onClick={() => setSelectedAccId(acc.id)}
                        className={`shrink-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                          acc.id === selectedAccId
                            ? 'border-[#007aff] bg-[#007aff]/10 text-[#007aff]'
                            : 'border-black/10 dark:border-white/10'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: acc.colorHex }}
                        />
                        <span>{acc.displayName}</span>
                      </button>
                    ))}
                  </div>

                  {activeAccount && (
                    <div className="space-y-3 p-3.5 rounded-xl border border-black/8 dark:border-white/10">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-semibold text-sm">{activeAccount.email}</div>
                          <div className="text-zinc-500">
                            IMAP {activeAccount.imapHost}:{activeAccount.imapPort} · SMTP{' '}
                            {activeAccount.smtpHost}:{activeAccount.smtpPort}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteAccount()}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-rose-600 hover:bg-rose-500/12 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>移除账号</span>
                        </button>
                      </div>

                      <div>
                        <label className="flex items-center gap-1 text-zinc-500 mb-1">
                          <Globe className="w-3.5 h-3.5" />
                          <span>该账号独立代理（影响 IMAP / SMTP / OAuth2 / mail-img://）</span>
                        </label>
                        <input
                          type="text"
                          value={proxyInput}
                          onChange={(e) => setProxyInput(e.target.value)}
                          placeholder="留空表示直连；支持 socks5://127.0.0.1:7890 或 http://127.0.0.1:7890"
                          className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                        />
                      </div>

                      <div>
                        <label className="block text-zinc-500 mb-1">默认发信签名档</label>
                        <textarea
                          rows={3}
                          value={signatureInput}
                          onChange={(e) => setSignatureInput(e.target.value)}
                          className="w-full p-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                        />
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <button
                          type="button"
                          disabled={testing}
                          onClick={() => void handleTestAccount()}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 cursor-pointer"
                        >
                          <Activity className="w-3.5 h-3.5 text-[#007aff]" />
                          <span>{testing ? '正在检测 IMAP/SMTP...' : '一键连通性体检'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleSaveAccountConfig()}
                          className="px-3.5 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] cursor-pointer"
                        >
                          保存账号配置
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
                            <div className="mt-1">{healthReport.errorMessage}</div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {tab === 'oauth' && (
            <div className="space-y-3">
              <div className="p-3 rounded-xl bg-sky-500/8 border border-sky-500/20 text-sky-900 dark:text-sky-200 leading-relaxed">
                为保证代码库不包含硬编码密钥，Google Desktop OAuth 2.0 凭据支持从构建环境变量（`OPENMAIL_GMAIL_CLIENT_ID`）读取，也可在此手动配置并加密存入本地 Keyring。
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
          )}
        </div>
      </div>
    </div>
  );
}
