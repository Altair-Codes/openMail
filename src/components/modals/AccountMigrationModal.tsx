import { useEffect, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileKey2,
  Loader2,
  Lock,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type {
  AccountMigrationExportResult,
  AccountMigrationImportResult,
  AccountMigrationPreview,
  MigrationConflictStrategy,
} from '../../types/mail';

type MigrationMode = 'export' | 'import';

interface AccountMigrationModalProps {
  open: boolean;
  initialMode?: MigrationMode;
  onClose: () => void;
  onImported?: () => Promise<void> | void;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;

function triggerTextFileDownload(fileName: string, content: string) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return;
  }
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AccountMigrationModal({
  open,
  initialMode = 'export',
  onClose,
  onImported,
}: AccountMigrationModalProps) {
  const { accounts, settings, showToast } = useMailStore();

  const [mode, setMode] = useState<MigrationMode>(initialMode);

  // Export states
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('');
  const [showExportPassphrase, setShowExportPassphrase] = useState(false);
  const [exportPin, setExportPin] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<AccountMigrationExportResult | null>(null);

  // Import states
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importContent, setImportContent] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [showImportPassphrase, setShowImportPassphrase] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<AccountMigrationPreview | null>(null);
  const [selectedImportEmails, setSelectedImportEmails] = useState<string[]>([]);
  const [conflictStrategy, setConflictStrategy] = useState<MigrationConflictStrategy>('skip');
  const [importResult, setImportResult] = useState<AccountMigrationImportResult | null>(null);

  useEffect(() => {
    if (!open) return;
    const latestAccounts = useMailStore.getState().accounts;
    setMode(initialMode);
    setSelectedExportIds(latestAccounts.map((a) => a.id));
    setExportPassphrase('');
    setExportPassphraseConfirm('');
    setShowExportPassphrase(false);
    setExportPin('');
    setExportBusy(false);
    setExportError(null);
    setExportResult(null);

    setImportFileName(null);
    setImportContent('');
    setImportPassphrase('');
    setShowImportPassphrase(false);
    setPreviewBusy(false);
    setImportBusy(false);
    setImportError(null);
    setPreviewData(null);
    setSelectedImportEmails([]);
    setConflictStrategy('skip');
    setImportResult(null);
  }, [open, initialMode]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const toggleExportAccount = (id: string) => {
    setSelectedExportIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleAllExport = () => {
    if (selectedExportIds.length === accounts.length) {
      setSelectedExportIds([]);
    } else {
      setSelectedExportIds(accounts.map((a) => a.id));
    }
  };

  const handleExport = async () => {
    setExportError(null);
    setExportResult(null);
    if (selectedExportIds.length === 0) {
      setExportError('请至少选择一个要导出的账号');
      return;
    }
    const cleanPass = exportPassphrase.trim();
    if (cleanPass.length < 6) {
      setExportError('迁移文件加密口令至少需要 6 个字符');
      return;
    }
    if (exportPassphrase !== exportPassphraseConfirm) {
      setExportError('两次输入的迁移加密口令不一致');
      return;
    }
    if (settings.vaultPinConfigured && !exportPin) {
      setExportError('本机已启用凭据查看安全锁，请输入解锁 PIN / 密码');
      return;
    }

    setExportBusy(true);
    try {
      const res = await mailApi.accountsMigrationExport(
        {
          accountIds: selectedExportIds,
          passphrase: cleanPass,
          pin: settings.vaultPinConfigured ? exportPin : null,
        },
        settings.demoMode,
      );
      setExportResult(res);
      triggerTextFileDownload(res.fileName, res.content);
      showToast(res.message);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportBusy(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setImportError(null);
    setPreviewData(null);
    setImportResult(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setImportError('迁移文件体积超过 5 MB 限制，请确认文件是否正确');
      return;
    }
    try {
      const text = await file.text();
      setImportFileName(file.name);
      setImportContent(text);
    } catch {
      setImportError('读取迁移文件失败，请重试');
    }
  };

  const handlePreview = async () => {
    setImportError(null);
    setImportResult(null);
    if (!importContent.trim()) {
      setImportError('请先选择 .openmail.json 迁移文件');
      return;
    }
    if (importPassphrase.trim().length < 6) {
      setImportError('请输入导出时设置的迁移加密口令（至少 6 位）');
      return;
    }
    setPreviewBusy(true);
    try {
      const preview = await mailApi.accountsMigrationPreview(
        {
          content: importContent,
          passphrase: importPassphrase.trim(),
        },
        settings.demoMode,
      );
      setPreviewData(preview);
      const nonExisting = preview.accounts.filter((a) => !a.alreadyExists).map((a) => a.email);
      setSelectedImportEmails(
        nonExisting.length > 0 ? nonExisting : preview.accounts.map((a) => a.email),
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewBusy(false);
    }
  };

  const toggleImportEmail = (email: string) => {
    setSelectedImportEmails((prev) =>
      prev.includes(email) ? prev.filter((item) => item !== email) : [...prev, email],
    );
  };

  const handleImport = async () => {
    if (!previewData) return;
    setImportError(null);
    if (selectedImportEmails.length === 0) {
      setImportError('请至少选择一个要导入的账号');
      return;
    }
    setImportBusy(true);
    try {
      const res = await mailApi.accountsMigrationImport(
        {
          content: importContent,
          passphrase: importPassphrase.trim(),
          selectedEmails: selectedImportEmails,
          conflictStrategy,
        },
        settings.demoMode,
      );
      setImportResult(res);
      if (onImported) {
        await onImported();
      }
      showToast(res.message, 5000);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="账号离线迁移"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/10 shadow-2xl overflow-hidden text-xs">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-black/8 dark:border-white/10 shrink-0">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-[#007aff]" />
            <h3 className="text-sm font-semibold">openMail 账号离线迁移</h3>
          </div>
          <button
            type="button"
            aria-label="关闭账号迁移弹窗"
            onClick={onClose}
            className="p-1 rounded-md hover:bg-black/6 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode switch */}
        <div className="flex gap-2 px-5 pt-3 border-b border-black/8 dark:border-white/10 shrink-0">
          <button
            type="button"
            onClick={() => setMode('export')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              mode === 'export'
                ? 'border-[#007aff] text-[#007aff]'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出账号包</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('import')}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition cursor-pointer ${
              mode === 'import'
                ? 'border-[#007aff] text-[#007aff]'
                : 'border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导入账号包</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-5 space-y-4">
          {mode === 'export' ? (
            accounts.length === 0 ? (
              <div className="py-12 text-center space-y-3 text-zinc-500 dark:text-zinc-400">
                <p>当前设备尚未绑定任何邮箱账号，无法导出。</p>
                <button
                  type="button"
                  onClick={() => setMode('import')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>前往导入已有迁移文件</span>
                </button>
              </div>
            ) : (
              <>
                <div className="p-3 rounded-xl bg-sky-500/8 border border-sky-500/20 text-sky-900 dark:text-sky-200 flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#007aff] shrink-0 mt-0.5" />
                  <div className="space-y-1 leading-relaxed">
                    <div className="font-medium">端到端加密离线迁移（无需远程服务器）</div>
                    <p className="text-[11px] opacity-85">
                      将所选账号的 IMAP/SMTP 配置、应用专用密码 / OAuth2 授权令牌、代理与签名通过 PBKDF2 + ChaCha20-Poly1305 加密导出为 `.openmail.json` 文件，可在另一台 openMail 客户端无损导入。请牢记口令，遗失无法找回。
                    </p>
                  </div>
                </div>

                {/* Account checklist */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-zinc-700 dark:text-zinc-200">
                      选择要导出的账号（已选 {selectedExportIds.length} / {accounts.length}）
                    </span>
                    <button
                      type="button"
                      onClick={toggleAllExport}
                      className="text-[11px] text-[#007aff] hover:underline cursor-pointer"
                    >
                      {selectedExportIds.length === accounts.length ? '取消全选' : '全选'}
                    </button>
                  </div>
                  <div className="max-h-44 overflow-y-auto mac-scrollbar rounded-xl border border-black/10 dark:border-white/10 divide-y divide-black/6 dark:divide-white/8">
                    {accounts.map((acc) => {
                      const checked = selectedExportIds.includes(acc.id);
                      return (
                        <label
                          key={acc.id}
                          className="flex items-center gap-2.5 px-3 py-2 hover:bg-black/3 dark:hover:bg-white/4 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleExportAccount(acc.id)}
                            className="rounded accent-[#007aff]"
                          />
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: acc.colorHex }}
                          />
                          <span className="flex-1 min-w-0">
                            <span className="font-medium truncate block">{acc.displayName}</span>
                            <span className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate block">
                              {acc.email}
                            </span>
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-[10.5px] text-zinc-600 dark:text-zinc-300 shrink-0">
                            {acc.authType === 'oauth2' ? 'OAuth 2.0' : '授权码/密码'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Passphrase inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-zinc-500 mb-1">设置迁移加密口令（至少 6 位）</label>
                    <div className="relative">
                      <input
                        type={showExportPassphrase ? 'text' : 'password'}
                        aria-label="设置迁移加密口令"
                        autoComplete="new-password"
                        value={exportPassphrase}
                        onChange={(e) => setExportPassphrase(e.target.value)}
                        placeholder="在目标设备导入时需输入此口令"
                        className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                      />
                      <button
                        type="button"
                        aria-label="切换显示迁移加密口令"
                        onClick={() => setShowExportPassphrase((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        {showExportPassphrase ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-zinc-500 mb-1">确认迁移加密口令</label>
                    <input
                      type={showExportPassphrase ? 'text' : 'password'}
                      aria-label="确认迁移加密口令"
                      autoComplete="new-password"
                      value={exportPassphraseConfirm}
                      onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                      placeholder="再次输入迁移加密口令"
                      className="w-full h-9 px-3 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-800"
                    />
                  </div>
                </div>

                {/* Security lock PIN input when enabled */}
                {settings.vaultPinConfigured && (
                  <div className="p-3 rounded-xl bg-amber-500/8 border border-amber-500/25 space-y-1.5">
                    <label className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-200">
                      <Lock className="w-3.5 h-3.5" />
                      <span>本机安全锁验证（导出含凭据账号需验证 PIN / 解锁密码）</span>
                    </label>
                    <input
                      type="password"
                      aria-label="本机安全锁 PIN"
                      autoComplete="off"
                      value={exportPin}
                      onChange={(e) => setExportPin(e.target.value)}
                      placeholder="输入本机凭据查看安全锁 PIN 或解锁密码"
                      className="w-full h-8 px-2.5 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                    />
                  </div>
                )}

                {exportError && (
                  <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-[11px]">
                    {exportError}
                  </div>
                )}

                {exportResult && (
                  <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-200">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{exportResult.message}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          triggerTextFileDownload(exportResult.fileName, exportResult.content)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-zinc-900/80 border border-emerald-500/30 text-[11px] text-emerald-800 dark:text-emerald-200 hover:bg-white cursor-pointer shrink-0"
                      >
                        <Download className="w-3 h-3" />
                        <span>重新下载</span>
                      </button>
                    </div>
                    <div className="text-[11px] text-emerald-900/80 dark:text-emerald-200/80">
                      文件名：<code className="font-mono">{exportResult.fileName}</code>
                      {exportResult.includesGmailOAuthClient && ' · 已附带 Gmail OAuth Client 凭据'}
                    </div>
                    {exportResult.missingSecretEmails.length > 0 && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300">
                        提示：以下账号本机钥匙串缺少密码/令牌，导入目标设备后需补充授权：{exportResult.missingSecretEmails.join('、')}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={exportBusy}
                    onClick={() => void handleExport()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 cursor-pointer"
                  >
                    {exportBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>导出加密迁移文件</span>
                  </button>
                </div>
              </>
            )
          ) : (
            <>
              {/* Step 1: Select file & passphrase */}
              <div className="p-3.5 rounded-xl border border-black/10 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-800/40 space-y-3">
                <div>
                  <label className="block font-medium text-zinc-700 dark:text-zinc-200 mb-1.5">
                    1. 选择 openMail 迁移文件（.openmail.json）
                  </label>
                  <div className="flex items-center gap-2.5">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/12 dark:border-white/15 bg-white dark:bg-zinc-900 hover:bg-black/4 dark:hover:bg-white/8 cursor-pointer font-medium">
                      <FileKey2 className="w-3.5 h-3.5 text-[#007aff]" />
                      <span>选择迁移文件</span>
                      <input
                        type="file"
                        aria-label="选择账号迁移文件"
                        accept=".json,.openmail,.openmail.json"
                        onChange={(e) => void handleFileChange(e)}
                        className="sr-only"
                      />
                    </label>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
                      {importFileName ? `已选择：${importFileName}` : '未选择文件（最大支持 5 MB）'}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-zinc-500 mb-1">2. 输入迁移文件加密口令</label>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type={showImportPassphrase ? 'text' : 'password'}
                        aria-label="输入迁移解密口令"
                        autoComplete="off"
                        value={importPassphrase}
                        onChange={(e) => setImportPassphrase(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handlePreview();
                          }
                        }}
                        placeholder="输入在原设备导出时设置的口令"
                        className="w-full h-9 pl-3 pr-9 rounded-lg border border-black/12 dark:border-white/12 bg-white dark:bg-zinc-900"
                      />
                      <button
                        type="button"
                        aria-label="切换显示迁移解密口令"
                        onClick={() => setShowImportPassphrase((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        {showImportPassphrase ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={previewBusy}
                      onClick={() => void handlePreview()}
                      className="h-9 px-3.5 rounded-lg bg-[#007aff] text-white font-medium hover:bg-[#0066d6] disabled:opacity-50 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      {previewBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>解密并预览账号</span>
                    </button>
                  </div>
                </div>
              </div>

              {importError && (
                <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-[11px]">
                  {importError}
                </div>
              )}

              {/* Step 2: Preview & conflict strategy */}
              {previewData && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span>
                      导出时间：{new Date(previewData.exportedAt * 1000).toLocaleString()} · 共 {previewData.accounts.length} 个账号
                      {previewData.hasGmailOAuthClient && ' · 含 Gmail OAuth Client 凭据'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedImportEmails(
                          selectedImportEmails.length === previewData.accounts.length
                            ? []
                            : previewData.accounts.map((a) => a.email),
                        )
                      }
                      className="text-[#007aff] hover:underline cursor-pointer"
                    >
                      {selectedImportEmails.length === previewData.accounts.length ? '取消全选' : '全选'}
                    </button>
                  </div>

                  <div className="max-h-48 overflow-y-auto mac-scrollbar rounded-xl border border-black/10 dark:border-white/10 divide-y divide-black/6 dark:divide-white/8">
                    {previewData.accounts.map((acc) => {
                      const checked = selectedImportEmails.includes(acc.email);
                      return (
                        <label
                          key={acc.email}
                          className="flex items-center gap-2.5 px-3 py-2 hover:bg-black/3 dark:hover:bg-white/4 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleImportEmail(acc.email)}
                            className="rounded accent-[#007aff]"
                          />
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: acc.colorHex }}
                          />
                          <span className="flex-1 min-w-0">
                            <span className="font-medium truncate block">
                              {acc.displayName} <span className="font-normal text-zinc-500">({acc.email})</span>
                            </span>
                            <span className="text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate block">
                              IMAP {acc.imapHost}:{acc.imapPort} · SMTP {acc.smtpHost}:{acc.smtpPort}
                            </span>
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {acc.alreadyExists && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10.5px] font-medium">
                                本机已存在
                              </span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10.5px] ${
                                acc.hasSecret
                                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-zinc-500/12 text-zinc-500'
                              }`}
                            >
                              {acc.hasSecret ? '含凭据' : '无凭据'}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>

                  {/* Conflict strategy */}
                  <div className="p-3 rounded-xl border border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-800/40 space-y-2">
                    <div className="font-medium text-zinc-700 dark:text-zinc-200">
                      同邮箱账号冲突处理策略
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="flex items-start gap-2 p-2 rounded-lg border border-black/8 dark:border-white/10 bg-white dark:bg-zinc-900 cursor-pointer">
                        <input
                          type="radio"
                          name="conflictStrategy"
                          checked={conflictStrategy === 'skip'}
                          onChange={() => setConflictStrategy('skip')}
                          className="mt-0.5 accent-[#007aff]"
                        />
                        <span>
                          <span className="font-medium block">跳过已有邮箱（推荐）</span>
                          <span className="text-[10.5px] text-zinc-500">仅导入本机尚不存在的新账号</span>
                        </span>
                      </label>
                      <label className="flex items-start gap-2 p-2 rounded-lg border border-black/8 dark:border-white/10 bg-white dark:bg-zinc-900 cursor-pointer">
                        <input
                          type="radio"
                          name="conflictStrategy"
                          checked={conflictStrategy === 'overwrite'}
                          onChange={() => setConflictStrategy('overwrite')}
                          className="mt-0.5 accent-[#007aff]"
                        />
                        <span>
                          <span className="font-medium block">覆盖更新已有邮箱</span>
                          <span className="text-[10.5px] text-zinc-500">保留本地邮件缓存，更新配置与凭据</span>
                        </span>
                      </label>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() => void handleImport()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 text-white font-medium hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                    >
                      {importBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>确认导入选中账号</span>
                    </button>
                  </div>
                </div>
              )}

              {importResult && (
                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-2">
                  <div className="flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-200">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{importResult.message}</span>
                  </div>
                  <div className="space-y-1 text-[11px]">
                    {importResult.items.map((item) => (
                      <div key={item.email} className="flex items-center justify-between gap-2">
                        <span className="truncate">
                          {item.displayName} ({item.email})
                          {item.note && (
                            <span className="text-amber-700 dark:text-amber-300 ml-1.5">
                              · {item.note}
                            </span>
                          )}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-zinc-900/70 shrink-0">
                          {item.action === 'imported'
                            ? '已新增'
                            : item.action === 'updated'
                              ? '已覆盖'
                              : '已跳过'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {!previewData && (
                <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>导入完成后后台将自动连接 IMAP 服务器并同步最新邮件。</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
