import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Clock,
  History,
  Loader2,
  Megaphone,
  RefreshCw,
  Settings2,
  ShoppingCart,
  Sparkles,
  Square,
  User,
  X,
} from 'lucide-react';
import { mailApi } from '../../services/mailApi';
import { useMailStore } from '../../stores/useMailStore';
import type { AiDigestRange, AiDigestReport, MessageCategory } from '../../types/mail';

interface AiDigestModalProps {
  open: boolean;
  onClose: () => void;
  onOpenMessage: (messageId: string) => void;
  onOpenAiSettings: () => void;
  onOpenHistoryView?: () => void;
}

const CATEGORY_META: Record<
  MessageCategory,
  {
    icon: typeof User;
    subtitle: string;
    iconColor: string;
    badgeBg: string;
  }
> = {
  primary: {
    icon: User,
    subtitle: '最重要的邮件',
    iconColor: 'text-[#007aff]',
    badgeBg: 'bg-[#007aff]/12 text-[#007aff] dark:text-sky-300',
  },
  transactions: {
    icon: ShoppingCart,
    subtitle: '收据、订单和物流',
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    badgeBg: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  updates: {
    icon: Bell,
    subtitle: '新闻、订阅项目和社交媒体',
    iconColor: 'text-violet-600 dark:text-violet-400',
    badgeBg: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
  },
  promotions: {
    icon: Megaphone,
    subtitle: '特别优惠和折扣等',
    iconColor: 'text-rose-500 dark:text-rose-400',
    badgeBg: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
  },
};

const RANGE_OPTIONS: { id: AiDigestRange; label: string }[] = [
  { id: 'today', label: '今日' },
  { id: 'week', label: '近 7 天' },
  { id: 'recent', label: '最近 80 封' },
];

function formatGeneratedAt(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function AiDigestModal({
  open,
  onClose,
  onOpenMessage,
  onOpenAiSettings,
  onOpenHistoryView,
}: AiDigestModalProps) {
  const {
    settings,
    selectedAccountId,
    accounts,
    aiDigestJob,
    aiDigestLastReport,
    aiDigestLastError,
    startAiDigestJob,
    cancelAiDigestJob,
    showToast,
  } = useMailStore();

  const [range, setRange] = useState<AiDigestRange>('today');
  const [localReport, setLocalReport] = useState<AiDigestReport | null>(null);
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const activeProvider =
    settings.aiProviders.find(
      (p) => p.id === settings.activeAiProviderId && p.apiKeyConfigured,
    ) ??
    settings.aiProviders.find((p) => p.apiKeyConfigured) ??
    null;

  const scopeAccount = selectedAccountId
    ? accounts.find((a) => a.id === selectedAccountId) ?? null
    : null;

  const isAiBusy = Boolean(aiDigestJob);
  const displayedReport =
    aiDigestLastReport && aiDigestLastReport.usedAi ? aiDigestLastReport : localReport;
  const errorMsg = localError ?? aiDigestLastError;

  const handleCloseKeepRunning = useCallback(() => {
    if (useMailStore.getState().aiDigestJob) {
      showToast('已转入后台继续生成，完成后可在左侧「AI 摘要」栏目查看');
    }
    onClose();
  }, [onClose, showToast]);

  const fetchLocalStats = useCallback(
    async (targetRange: AiDigestRange) => {
      setLoadingLocal(true);
      setLocalError(null);
      try {
        const res = await mailApi.aiDigestMessages({
          range: targetRange,
          accountId: selectedAccountId,
          providerId: activeProvider?.id ?? null,
          useAi: false,
          applyReclassify: false,
        });
        setLocalReport(res);
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingLocal(false);
      }
    },
    [activeProvider?.id, selectedAccountId],
  );

  useEffect(() => {
    if (!isAiBusy || !aiDigestJob) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - aiDigestJob.startedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isAiBusy, aiDigestJob]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) {
        e.preventDefault();
        handleCloseKeepRunning();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleCloseKeepRunning]);

  useEffect(() => {
    if (!open) {
      setLocalReport(null);
      setLocalError(null);
      return;
    }
    if (useMailStore.getState().aiDigestJob) {
      // Do not overwrite or conflict with running background job
      return;
    }
    void fetchLocalStats(range);
  }, [open, range, fetchLocalStats]);

  if (!open) return null;

  const handleStartAi = (applyReclassify: boolean) => {
    if (!activeProvider) return;
    setLocalError(null);
    void startAiDigestJob({
      range,
      accountId: selectedAccountId,
      providerId: activeProvider.id,
      applyReclassify,
      totalCount: localReport?.totalCount ?? aiDigestLastReport?.totalCount ?? 0,
    });
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseKeepRunning();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-2xl max-h-[88vh] rounded-3xl bg-[#f4f4f6] dark:bg-zinc-950 border border-black/10 dark:border-white/12 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 pt-5 pb-4 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#007aff] shrink-0" />
              <h2 className="text-xl font-bold tracking-tight text-zinc-950 dark:text-white">
                AI 邮件摘要与整理
              </h2>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              在“主要”中查找重要邮件，并将其他邮件整理至“交易”、“更新”和“推广”。
              {scopeAccount ? `（当前范围：${scopeAccount.displayName}）` : '（当前范围：所有收件箱）'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenHistoryView && (
              <button
                type="button"
                onClick={onOpenHistoryView}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-black/8 dark:border-white/10 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-black/5 dark:hover:bg-white/10 transition cursor-pointer"
              >
                <History className="w-3.5 h-3.5 text-[#007aff]" />
                <span>查看历史栏目</span>
              </button>
            )}
            <button
              type="button"
              aria-label="关闭 AI 摘要"
              onClick={handleCloseKeepRunning}
              title={isAiBusy ? '关闭弹窗（任务将继续在后台执行）' : '关闭'}
              className="w-9 h-9 rounded-full bg-white dark:bg-zinc-900 border border-black/8 dark:border-white/10 shadow-xs flex items-center justify-center text-zinc-600 dark:text-zinc-300 hover:bg-black/5 dark:hover:bg-white/10 transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Range & Actions Bar */}
        <div className="px-6 pb-3 flex items-center justify-between gap-2 flex-wrap shrink-0">
          <div className="flex items-center gap-1 bg-black/6 dark:bg-white/8 p-0.5 rounded-xl">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={isAiBusy}
                onClick={() => {
                  // Switching range shows local stats for the newly selected range
                  useMailStore.setState({ aiDigestLastReport: null });
                  setRange(opt.id);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  range === opt.id
                    ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {isAiBusy ? (
              <button
                type="button"
                onClick={() => void cancelAiDigestJob()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium shadow-xs transition cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止生成 ({elapsedSec}s)</span>
              </button>
            ) : activeProvider ? (
              <>
                <button
                  type="button"
                  disabled={loadingLocal}
                  onClick={() => handleStartAi(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white text-xs font-medium shadow-xs transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI 生成摘要</span>
                </button>
                <button
                  type="button"
                  disabled={loadingLocal}
                  onClick={() => handleStartAi(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 hover:bg-black/5 dark:hover:bg-white/8 disabled:opacity-50 text-zinc-800 dark:text-zinc-200 text-xs font-medium transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>AI 整理并重分类</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#007aff] hover:bg-[#0066d6] text-white text-xs font-medium shadow-xs transition cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5" />
                <span>前往配置 AI 模型</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Cards + Fixed Waiting Overlay */}
        <div className="flex-1 min-h-0 relative flex flex-col">
          {isAiBusy && aiDigestJob && (
            <div
              role="status"
              aria-live="polite"
              aria-label={
                aiDigestJob.applyReclassify ? '正在整理并重分类邮件' : '正在生成 AI 邮件摘要'
              }
              data-testid="ai-digest-loading-overlay"
              className="absolute inset-0 z-20 flex items-center justify-center bg-[#f4f4f6]/75 dark:bg-zinc-950/75 backdrop-blur-[2px] animate-[openmail-fade-in_150ms_ease-out]"
            >
              <div className="mx-6 px-6 py-5 rounded-2xl bg-white/95 dark:bg-zinc-900/95 border border-black/10 dark:border-white/12 shadow-xl flex flex-col items-center gap-3 max-w-sm text-center">
                <div className="w-10 h-10 rounded-2xl bg-[#007aff]/12 dark:bg-sky-400/15 flex items-center justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-[#007aff] dark:text-sky-400" />
                </div>
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-zinc-950 dark:text-white">
                    {aiDigestJob.applyReclassify
                      ? '正在整理并重分类邮件...'
                      : '正在生成 AI 邮件摘要...'}
                  </div>
                  <div className="text-xs text-zinc-600 dark:text-zinc-300">
                    {aiDigestJob.providerName}
                    {aiDigestJob.model ? ` (${aiDigestJob.model})` : ''} 正在分析{' '}
                    {aiDigestJob.totalCount || displayedReport?.totalCount || 0} 封邮件
                  </div>
                  <div className="text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                    已等待 {elapsedSec}s · 思考型模型可能需要 10–30 秒
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleCloseKeepRunning}
                    className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-zinc-700 dark:text-zinc-200 text-xs font-medium transition cursor-pointer"
                  >
                    后台继续
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelAiDigestJob()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-medium transition cursor-pointer"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>停止生成</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar px-6 pb-6 space-y-3">
            {!activeProvider && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
                <span>
                  尚未配置 AI 厂商 API Key（支持 DeepSeek、Kimi、智谱 GLM、MiniMax 等），当前显示本地精确统计摘要。
                </span>
                <button
                  type="button"
                  onClick={onOpenAiSettings}
                  className="shrink-0 font-medium text-[#007aff] hover:underline cursor-pointer"
                >
                  去配置
                </button>
              </div>
            )}

            {errorMsg && (
              <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {displayedReport?.aiError && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{displayedReport.aiError}</span>
              </div>
            )}

            {loadingLocal && !displayedReport && (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-zinc-500">
                <Loader2 className="w-4 h-4 animate-spin text-[#007aff]" />
                <span>正在汇总邮件统计...</span>
              </div>
            )}

            {displayedReport && (
              <>
                <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/10 p-4 shadow-2xs space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-white flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#007aff]" />
                      <span>
                        {displayedReport.usedAi ? 'AI 总体摘要' : `${displayedReport.rangeLabel}统计`}
                      </span>
                    </span>
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                      共 {displayedReport.totalCount} 封 · {displayedReport.unreadCount} 封未读 ·{' '}
                      {displayedReport.senderCount} 位发件人
                    </span>
                  </div>
                  <p className="text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-200">
                    {displayedReport.overview}
                  </p>

                  {displayedReport.actionItems.length > 0 && (
                    <div className="pt-2 border-t border-black/6 dark:border-white/8 space-y-1.5">
                      <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        重点待办与提醒
                      </div>
                      {displayedReport.actionItems.map((item, idx) => (
                        <button
                          key={`${item.title}-${idx}`}
                          type="button"
                          disabled={!item.messageId}
                          onClick={() => {
                            if (item.messageId) {
                              onOpenMessage(item.messageId);
                              onClose();
                            }
                          }}
                          className="w-full text-left px-2.5 py-1.5 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] hover:bg-[#007aff]/10 transition cursor-pointer disabled:cursor-default"
                        >
                          <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                            {item.title}
                          </div>
                          {item.detail && (
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                              {item.detail}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {displayedReport.categories.map((cat) => {
                  const meta = CATEGORY_META[cat.category] ?? CATEGORY_META.updates;
                  const Icon = meta.icon;
                  return (
                    <div
                      key={cat.category}
                      className="rounded-2xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/10 p-4 shadow-2xs space-y-2.5"
                    >
                      <div className="flex items-start gap-3">
                        <div className="mt-0.5 shrink-0">
                          <Icon className={`w-5 h-5 ${meta.iconColor}`} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="text-[15px] font-semibold text-zinc-950 dark:text-white">
                              {cat.label}
                            </h3>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${meta.badgeBg}`}
                            >
                              {cat.count} 封{cat.unreadCount > 0 ? ` · ${cat.unreadCount} 未读` : ''}
                            </span>
                          </div>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">{meta.subtitle}</p>
                        </div>
                      </div>

                      <div className="pt-2.5 border-t border-black/6 dark:border-white/8 text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-200 pl-8">
                        {cat.summary}
                      </div>

                      {cat.highlights.length > 0 && (
                        <div className="pl-8 space-y-1">
                          {cat.highlights.map((hl) => (
                            <button
                              key={hl.messageId}
                              type="button"
                              onClick={() => {
                                onOpenMessage(hl.messageId);
                                onClose();
                              }}
                              className="w-full flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/8 text-left transition cursor-pointer"
                            >
                              <span className="truncate text-xs text-zinc-800 dark:text-zinc-200">
                                <span className="font-medium">{hl.sender}</span>
                                <span className="text-zinc-400 mx-1">·</span>
                                <span>{hl.subject}</span>
                              </span>
                              <span className="text-[10.5px] text-zinc-400 shrink-0">查看</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                <div className="pt-1 px-2 flex items-start gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <Clock className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-70" />
                  <div className="leading-relaxed">
                    <span>
                      “交易”、“更新”或“推广”中的重要即时信息也可能在“主要”中展示。
                    </span>
                    {displayedReport.usedAi && displayedReport.providerName && (
                      <span className="ml-1.5 text-zinc-400 tabular-nums">
                        生成于 {formatGeneratedAt(displayedReport.generatedAt)} ·{' '}
                        {displayedReport.providerName}
                        {displayedReport.model ? ` (${displayedReport.model})` : ''}。
                      </span>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
