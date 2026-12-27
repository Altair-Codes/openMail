import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  RotateCw,
  Send,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useMailStore } from '../../stores/useMailStore';
import type { AccountSummary, OutboxItem } from '../../types/mail';

interface OutboxWorkspaceProps {
  onOpenSentView: () => void;
  onOpenAccountSettings: (account: AccountSummary) => void;
}

function formatOutboxTime(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusMeta(item: OutboxItem): {
  label: string;
  cls: string;
  icon: typeof AlertTriangle;
} {
  if (item.status === 'sent') {
    return {
      label: '已发送',
      cls: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
      icon: CheckCircle2,
    };
  }
  if (item.status === 'sending') {
    return {
      label: '正在投递',
      cls: 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25',
      icon: Loader2,
    };
  }
  if (item.status === 'failed') {
    return {
      label:
        item.retryCount > 3
          ? `发送失败 (已重试 ${item.retryCount} 次)`
          : `发送失败 (${item.retryCount}/3)`,
      cls: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
      icon: AlertTriangle,
    };
  }
  return {
    label: '等待发送',
    cls: 'bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25',
    icon: Clock,
  };
}

export function OutboxWorkspace({
  onOpenSentView,
  onOpenAccountSettings,
}: OutboxWorkspaceProps) {
  const {
    accounts,
    outboxItems,
    loadOutbox,
    retryOutboxItem,
    deleteOutboxItem,
  } = useMailStore();

  const [filter, setFilter] = useState<'attention' | 'all'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const accountMap = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const failedCount = useMemo(
    () => outboxItems.filter((item) => item.status === 'failed').length,
    [outboxItems],
  );
  const pendingCount = useMemo(
    () =>
      outboxItems.filter(
        (item) => item.status === 'pending' || item.status === 'sending',
      ).length,
    [outboxItems],
  );

  const visibleItems = useMemo(() => {
    const list =
      filter === 'attention'
        ? outboxItems.filter((item) => item.status !== 'sent')
        : outboxItems;
    return [...list].sort((a, b) => {
      const rank = (s: OutboxItem['status']) =>
        s === 'failed' ? 0 : s === 'sending' ? 1 : s === 'pending' ? 2 : 3;
      const diff = rank(a.status) - rank(b.status);
      return diff !== 0 ? diff : b.createdAt - a.createdAt;
    });
  }, [filter, outboxItems]);

  const handleRetry = async (id: string) => {
    setBusyId(id);
    try {
      await retryOutboxItem(id);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await deleteOutboxItem(id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <main className="flex-1 h-full min-h-0 flex flex-col bg-white dark:bg-zinc-950 overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b border-black/8 dark:border-white/10 flex items-center justify-between gap-4 shrink-0">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2">
            <Send className="w-4 h-4 text-[#007aff]" />
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              发件箱（投递队列）
            </h2>
            {failedCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-500/15 text-rose-700 dark:text-rose-300">
                {failedCount} 封失败
              </span>
            )}
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                {pendingCount} 封待发
              </span>
            )}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            查看发送状态、失败原因与重试记录；发信成功后将立即同步到「所有已发送」。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex items-center rounded-lg bg-black/5 dark:bg-white/8 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                filter === 'all'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              全部 ({outboxItems.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('attention')}
              className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                filter === 'attention'
                  ? 'bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-2xs'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white'
              }`}
            >
              失败/待发 ({failedCount + pendingCount})
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadOutbox()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-black/10 dark:border-white/12 hover:bg-black/5 dark:hover:bg-white/8 text-xs font-medium cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>刷新队列</span>
          </button>
          <button
            type="button"
            onClick={onOpenSentView}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#007aff]/10 hover:bg-[#007aff]/18 text-[#007aff] dark:text-sky-300 text-xs font-medium cursor-pointer"
          >
            <span>查看所有已发送</span>
          </button>
        </div>
      </div>

      {/* Items */}
      <div className="flex-1 min-h-0 overflow-y-auto mac-scrollbar p-6">
        {visibleItems.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-zinc-400 dark:text-zinc-500 text-center space-y-2 py-12">
            <CheckCircle2 className="w-10 h-10 opacity-35" />
            <p className="text-sm font-medium">
              {filter === 'attention' ? '没有失败或待发送的邮件' : '发件箱为空'}
            </p>
            <p className="text-xs max-w-sm">
              发送邮件时，这里会实时记录投递结果；若遇到代理节点拦截 SMTP 或网络波动，邮件会保留在此处并展示详细原因。
            </p>
          </div>
        ) : (
          <div className="max-w-4xl mx-auto space-y-3">
            {visibleItems.map((item) => {
              const acc = accountMap.get(item.accountId);
              const meta = statusMeta(item);
              const StatusIcon = meta.icon;
              const isBusy = busyId === item.id;
              return (
                <article
                  key={item.id}
                  data-testid="outbox-item-card"
                  className={`rounded-2xl border p-4 space-y-3 text-xs transition ${
                    item.status === 'failed'
                      ? 'border-rose-500/30 bg-rose-500/[0.04]'
                      : 'border-black/8 dark:border-white/10 bg-zinc-50/70 dark:bg-zinc-900/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${meta.cls}`}
                        >
                          <StatusIcon
                            className={`w-3 h-3 ${item.status === 'sending' ? 'animate-spin' : ''}`}
                          />
                          <span>{meta.label}</span>
                        </span>
                        <span className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate">
                          {item.subject || '(无主题)'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-zinc-500 dark:text-zinc-400 flex-wrap">
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: acc?.colorHex ?? '#007aff' }}
                          />
                          <span>发件：{acc?.email ?? item.accountId}</span>
                        </span>
                        <span className="truncate">
                          收件：{item.to.join('、') || '(无)'}
                        </span>
                        <span className="tabular-nums">
                          {item.status === 'sent'
                            ? `发送于 ${formatOutboxTime(item.createdAt)}`
                            : formatOutboxTime(item.createdAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {item.status !== 'sent' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRetry(item.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#007aff] hover:bg-[#0066d6] disabled:opacity-50 text-white font-medium cursor-pointer"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                          <span>{item.status === 'failed' ? '立即重试' : '重新投递'}</span>
                        </button>
                      )}
                      {acc && item.status === 'failed' && (
                        <button
                          type="button"
                          onClick={() => onOpenAccountSettings(acc)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/12 dark:border-white/15 hover:bg-black/5 dark:hover:bg-white/8 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          <span>账号设置</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(item.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>移除记录</span>
                      </button>
                    </div>
                  </div>

                  {item.lastError && (
                    <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-300 leading-relaxed break-words select-text">
                      <span className="font-semibold">失败原因：</span>
                      {item.lastError}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
