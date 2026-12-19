"use client";
import { useState } from "react";
import { CheckCircle2, CloudOff, RefreshCw, Clock3, CircleAlert } from "lucide-react";
import { useApp } from "./app/app-provider";
import { useConfirm } from "./confirm-dialog";
import { deleteOperation } from "@/lib/outbox-idb";
import type { OutboxOperation } from "@/lib/outbox-core";

export function SyncCenter() {
  const { accountId, offline, lastSyncedAt, refresh, queue, queueError, syncing, flushQueue, refreshQueue, setToast } = useApp();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const disabled = busy || syncing;
  const Icon = offline ? CloudOff : queue.failed.length ? CircleAlert : queue.pending.length ? Clock3 : CheckCircle2;
  const discard = async (row: OutboxOperation) => {
    if (!await confirm("将从本机移除「" + row.label + "」的失败记录。此操作无法撤销，也不会改变服务器数据。", { title: "移除失败记录？", confirmLabel: "移除", tone: "danger" })) return;
    setBusy(true);
    try { await deleteOperation(row.opId); await refreshQueue(); }
    catch { setToast("无法移除，请检查本机存储"); }
    finally { setBusy(false); }
  };
  const retry = async () => {
    setBusy(true);
    try { if (queue.pending.length) await flushQueue(); else { await refreshQueue(); await refresh(); } }
    finally { setBusy(false); }
  };
  return <section className="surface mb-4 rounded-2xl p-4" aria-label="本机同步中心">
    <div className="flex flex-wrap items-center gap-3">
      <Icon size={21} className="text-[var(--primary)]" />
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-sm font-bold">同步中心 · {offline ? "离线" : "在线"}</h2>
        <p role="status" className="m-0 mt-1 text-xs muted">上次刷新 {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString("zh-CN") : "暂无记录"}</p>
      </div>
      <button disabled={offline || disabled || !accountId} className="btn-ghost flex min-h-10 items-center gap-1.5 text-xs" onClick={retry}><RefreshCw size={14} />{disabled ? "处理中…" : queue.pending.length ? "重试同步" : "立即刷新"}</button>
    </div>
    {queueError && <p role="alert">{queueError}</p>}
    {queue.legacy > 0 && <p className="text-xs muted">有 {queue.legacy} 条旧版记录无法确定所属账号，已保留在本机并暂停发送。</p>}
    <details className="mt-3 border-t border-[var(--border)] pt-2 text-xs" open={queue.failed.length > 0 || undefined}>
      <summary className="cursor-pointer py-1 font-semibold">本机队列 · 待发送 {queue.pending.length} · 需处理 {queue.failed.length}</summary>
      {!accountId ? <p>等待确认登录账号</p> : !queueError && !queue.failed.length && !queue.pending.length && <p className="muted">当前账号没有待同步操作。</p>}
      {[...queue.failed, ...queue.pending].map(row => <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-soft)] p-3" key={row.opId}>
        {row.blocked ? <CircleAlert size={16} /> : <Clock3 size={16} />}
        <div className="min-w-32 flex-1 break-all"><strong>{row.label}</strong>
          <div className="mt-1 muted">{new Date(row.createdAt).toLocaleString("zh-CN")} · {row.blocked ? "已暂停" : row.attempts ? "等待自动重试" : "待发送"} · 已尝试 {row.attempts} 次</div>
          {row.lastError && <div className="mt-1 text-[var(--danger-strong)]">{row.lastError}</div>}
        </div>
        {row.blocked && <div className="flex gap-2"><button className="btn-ghost min-h-10" disabled={offline || disabled} onClick={() => flushQueue({ retryId: row.opId })}>重试</button><button disabled={disabled} className="btn-ghost min-h-10" onClick={() => discard(row)}>移除</button></div>}
      </div>)}
    </details>
  </section>;
}
