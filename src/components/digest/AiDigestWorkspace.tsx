import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Clock,
  Loader2,
  Megaphone,
  RefreshCw,
  Settings2,
  ShoppingCart,
  Sparkles,
  Square,
  Trash2,
  User,
} from 'lucide-react';
import { useMailStore } from '../../stores/useMailStore';
import type { AiDigestRange, MessageCategory } from '../../types/mail';

interface AiDigestWorkspaceProps {
  onOpenMessage: (messageId: string) => void;
  onOpenAiSettings: () => void;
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

function formatDigestTimestamp(unixSec: number, withSeconds = false): string {
  const date = new Date(unixSec * 1000);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: false,
  });
}

export function AiDigestWorkspace({
  onOpenMessage,
  onOpenAiSettings,
}: AiDigestWorkspaceProps) {
  const {
    settings,
    accounts,
    aiDigestHistory,
    selectedDigestId,
    aiDigestJob,
    aiDigestLastError,
    loadAiDigests,
    selectSavedDigest,
    deleteSavedDigest,
    startAiDigestJob,
    cancelAiDigestJob,
  } = useMailStore();

  const [range, setRange] = useState<AiDigestRange>('today');
  const [scopeAccountId, setScopeAccountId] = useState<string>('');
  const [elapsedSec, setElapsedSec] = useState(0);

  const activeProvider = useMemo(
    () =>
      settings.aiProviders.find(
        (p) => p.id === settings.activeAiProviderId && p.apiKeyConfigured,
      ) ??
      settings.aiProviders.find((p) => p.apiKeyConfigured) ??
      null,
    [settings.aiProviders, settings.activeAiProviderId],
  );

  useEffect(() => {
    void loadAiDigests();
  }, [loadAiDigests]);

  useEffect(() => {
    if (!aiDigestJob) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - aiDigestJob.startedAt) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [aiDigestJob]);

  const selectedEntry = useMemo(
    () =>
      aiDigestHistory.find((item) => item.id === selectedDigestId) ??
      aiDigestHistory[0] ??
      null,
    [aiDigestHistory, selectedDigestId],
  );

  const handleTrigger = (applyReclassify: boolean) => {
    if (!activeProvider) {
      onOpenAiSettings();
      return;
    }
    void startAiDigestJob({
      range,
      accountId: scopeAccountId || null,
      providerId: activeProvider.id,
      applyReclassify,
      totalCount: 0,
    });
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden bg-[#f6f6f8] dark:bg-zinc-950">
      {/* Left History Column */}
      <aside className="w-[300px] shrink-0 h-full flex flex-col border-r border-black/8 dark:border-white/10 bg-white/95 dark:bg-zinc-900/95">
        <div className="px-4 py-3 border-b border-black/6 dark:border-white/8 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-white flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-[#007aff]" />
              <span>AI 摘要记录</span>
            </h2>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
              共 {aiDigestHistory.length} 条历史摘要（保留最新 50 条）
            </p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto mac-scrollbar p-2.5 space-y-2">
          {/* Running background job card */}
          {aiDigestJob && (
            <div
              data-testid="digest-workspace-running-card"
              className="p-3 rounded-xl bg-[#007aff]/10 dark:bg-sky-400/12 border border-[#007aff]/30 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#007aff] dark:text-sky-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {aiDigestJob.applyReclassify ? '后台整理分类中...' : '后台生成摘要中...'}
                  </span>
                </span>
                <span className="text-[11px] text-[#007aff]/80 dark:text-sky-300/80 tabular-nums">
                  {elapsedSec}s
                </span>
              </div>
              <div className="text-[11px] text-zinc-600 dark:text-zinc-300 leading-snug">
                {aiDigestJob.accountLabel} · {aiDigestJob.providerName}
                {aiDigestJob.model ? ` (${aiDigestJob.model})` : ''}
              </div>
              <button
                type="button"
                onClick={() => void cancelAiDigestJob()}
                className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 rounded-lg bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-[11px] font-medium transition cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止生成</span>
              </button>
            </div>
          )}

          {aiDigestHistory.length === 0 && !aiDigestJob ? (
            <div className="py-12 px-4 text-center space-y-2 text-zinc-400 dark:text-zinc-500">
              <Sparkles className="w-7 h-7 mx-auto opacity-40" />
              <p className="text-xs font-medium">暂无已生成的 AI 摘要</p>
              <p className="text-[11px] leading-relaxed">
                在右侧点击「AI 生成摘要」后，结果与生成时间会自动归档在此处。
              </p>
            </div>
          ) : (
            aiDigestHistory.map((item) => {
              const active = selectedEntry?.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`group relative rounded-xl border transition ${
                    active
                      ? 'bg-[#007aff] text-white border-transparent shadow-xs'
                      : 'bg-zinc-50/70 dark:bg-zinc-900/70 hover:bg-black/5 dark:hover:bg-white/6 border-black/6 dark:border-white/8 text-zinc-800 dark:text-zinc-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectSavedDigest(item.id)}
                    className="w-full text-left px-3 py-2.5 space-y-1 cursor-pointer pr-8"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{item.rangeLabel}</span>
                      <span
                        className={`text-[10.5px] tabular-nums shrink-0 ${
                          active ? 'text-white/80' : 'text-zinc-500 dark:text-zinc-400'
                        }`}
                      >
                        {item.totalCount} 封
                      </span>
                    </div>
                    <div
                      className={`text-[11px] truncate ${
                        active ? 'text-white/90' : 'text-zinc-600 dark:text-zinc-300'
                      }`}
                    >
                      {item.accountLabel}
                      {item.model ? ` · ${item.model}` : item.providerName ? ` · ${item.providerName}` : ''}
                    </div>
                    <div
                      className={`flex items-center gap-1 text-[10.5px] tabular-nums ${
                        active ? 'text-white/75' : 'text-zinc-400 dark:text-zinc-500'
                      }`}
                    >
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>生成于 {formatDigestTimestamp(item.createdAt)}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    title="删除该条摘要"
                    aria-label={`删除摘要 ${item.rangeLabel}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteSavedDigest(item.id);
                    }}
                    className={`absolute top-2 right-2 p-1 rounded-md opacity-0 group-hover:opacity-100 transition cursor-pointer ${
                      active
                        ? 'text-white/80 hover:bg-white/20 hover:text-white'
                        : 'text-zinc-400 hover:bg-rose-500/12 hover:text-rose-500'
                    }`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Digest Detail Pane */}
      <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Action Header */}
        <div className="px-6 py-3 border-b border-black/8 dark:border-white/10 bg-white/85 dark:bg-zinc-900/80 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1 bg-black/6 dark:bg-white/8 p-0.5 rounded-xl">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={Boolean(aiDigestJob)}
                  onClick={() => setRange(opt.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer disabled:opacity-50 ${
                    range === opt.id
                      ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs'
                      : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <select
              aria-label="选择摘要账号范围"
              value={scopeAccountId}
              disabled={Boolean(aiDigestJob)}
              onChange={(e) => setScopeAccountId(e.target.value)}
              className="h-7 px-2 rounded-lg border border-black/10 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs disabled:opacity-50"
            >
              <option value="">所有收件箱</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.displayName === acc.email ? acc.email : `${acc.displayName} (${acc.email})`}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            {aiDigestJob ? (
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
                  onClick={() => handleTrigger(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#007aff] hover:bg-[#0066d6] text-white text-xs font-medium shadow-xs transition cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI 生成摘要</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleTrigger(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/12 hover:bg-black/5 dark:hover:bg-white/8 text-zinc-800 dark:text-zinc-200 text-xs font-medium transition cursor-pointer"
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

        {/* Scrollable Content + Optional Loading Overlay */}
        <div className="flex-1 min-h-0 relative flex flex-col">
          {aiDigestJob && (
            <div
              role="status"
              aria-live="polite"
              className="absolute inset-0 z-20 flex items-center justify-center bg-[#f6f6f8]/72 dark:bg-zinc-950/72 backdrop-blur-[2px] animate-[openmail-fade-in_150ms_ease-out]"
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
                    {aiDigestJob.accountLabel} · {aiDigestJob.providerName}
                    {aiDigestJob.model ? ` (${aiDigestJob.model})` : ''}
                  </div>
                  <div className="text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                    已等待 {elapsedSec}s · 可随时切换到邮件列表浏览，后台会继续完成
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void cancelAiDigestJob()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 text-xs font-medium transition cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>停止生成并释放任务</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-6 space-y-4">
            {aiDigestLastError && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{aiDigestLastError}</span>
              </div>
            )}

            {!selectedEntry ? (
              <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-center gap-3 text-zinc-500 dark:text-zinc-400">
                <div className="w-12 h-12 rounded-2xl bg-[#007aff]/10 text-[#007aff] flex items-center justify-center">
                  <Sparkles className="w-6 h-6" />
                </div>
                <div className="space-y-1 max-w-sm">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    尚未保存任何 AI 邮件摘要
                  </h3>
                  <p className="text-xs leading-relaxed">
                    选择时间范围与账号后点击「AI 生成摘要」，生成的摘要及精确生成时间会自动保存至此栏目，误关弹窗也不会中断任务。
                  </p>
                </div>
                {activeProvider && !aiDigestJob && (
                  <button
                    type="button"
                    onClick={() => handleTrigger(false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#007aff] hover:bg-[#0066d6] text-white text-xs font-medium shadow-xs cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>立即生成 AI 摘要</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="max-w-3xl space-y-3">
                {/* Metadata Banner */}
                <div className="rounded-2xl bg-white dark:bg-zinc-900 border border-black/6 dark:border-white/10 p-4 shadow-2xs space-y-2.5">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="space-y-0.5">
                      <h1 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
                        <Sparkles className="w-4 h-4 text-[#007aff]" />
                        <span>{selectedEntry.rangeLabel} · {selectedEntry.accountLabel}</span>
                      </h1>
                      <div className="flex items-center gap-2 flex-wrap text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          生成时间：{formatDigestTimestamp(selectedEntry.createdAt, true)}
                        </span>
                        {selectedEntry.providerName && (
                          <span>
                            · 模型：{selectedEntry.providerName}
                            {selectedEntry.model ? ` (${selectedEntry.model})` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[#007aff]/10 text-[#007aff] dark:text-sky-300 tabular-nums shrink-0">
                      共 {selectedEntry.totalCount} 封 · {selectedEntry.unreadCount} 未读
                    </span>
                  </div>

                  <p className="text-[13.5px] leading-relaxed text-zinc-700 dark:text-zinc-200 pt-1">
                    {selectedEntry.report.overview}
                  </p>

                  {selectedEntry.report.actionItems.length > 0 && (
                    <div className="pt-2.5 border-t border-black/6 dark:border-white/8 space-y-1.5">
                      <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        重点待办与提醒
                      </div>
                      {selectedEntry.report.actionItems.map((item, idx) => (
                        <button
                          key={`${item.title}-${idx}`}
                          type="button"
                          disabled={!item.messageId}
                          onClick={() => item.messageId && onOpenMessage(item.messageId)}
                          className="w-full text-left px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.04] hover:bg-[#007aff]/10 transition cursor-pointer disabled:cursor-default"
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

                {/* Category Cards */}
                {selectedEntry.report.categories.map((cat) => {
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
                              onClick={() => onOpenMessage(hl.messageId)}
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
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
