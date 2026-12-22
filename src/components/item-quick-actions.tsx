"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Minus, RotateCcw } from "lucide-react";
import { RemainingControl, saveRemaining, type RemainingItem, type SaveRemaining } from "./remaining-control";
import { request } from "./shared";

export function ItemQuickActions({ item, isLiquid }: { item: RemainingItem; isLiquid: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<(() => Promise<unknown>) | null>(null);
  const disabled = busy || pending;

  function start() {
    setBusy(true);
    setError("");
    setMessage("");
    setUndo(null);
  }

  async function run(action: () => Promise<unknown>, success: string) {
    start();
    try {
      await action();
      setMessage(success);
      startTransition(() => router.refresh());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  const adjust: SaveRemaining = async (base, next) => {
    start();
    try {
      const saved = await saveRemaining(base, next);
      setMessage(`余量已更新为 ${saved.updated.remainingPercent}%`);
      setUndo(() => saved.undo);
      startTransition(() => router.refresh());
    } catch (cause) {
      if (cause instanceof Error && "status" in cause && cause.status === 409) startTransition(() => router.refresh());
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  // 保留详情页原本的一键操作。打开精调时收起它们，防止覆盖正在预览的数值。
  function quick(next: number) {
    void adjust(item, next).catch(cause => setError(cause instanceof Error ? cause.message : "调整失败，请重试"));
  }

  return <>
    {isLiquid ? (
      <RemainingControl item={item} onSave={adjust} disabled={disabled}>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" onClick={() => quick(Math.max(0, item.remainingPercent - 10))}
            disabled={disabled || item.remainingPercent <= 0}
            className="btn-ghost inline-flex min-h-11 items-center gap-1.5 px-3 text-sm disabled:opacity-50"
            aria-label="少 10%,余量减少 10%">
            <Minus size={15} />少 10%
          </button>
          <button type="button" onClick={() => quick(100)} disabled={disabled || item.remainingPercent >= 100}
            className="btn-ghost inline-flex min-h-11 items-center gap-1.5 px-3 text-sm disabled:opacity-50"
            aria-label="满上,余量重置为 100%">
            <RotateCcw size={15} />满上
          </button>
        </div>
      </RemainingControl>
    ) : (
      <button type="button" disabled={disabled}
        onClick={() => void run(() => request(`/api/items/${item.id}/consume`, { method: "POST" }), `已用掉 1 ${item.unit}`)}
        className="btn-primary inline-flex min-h-11 items-center gap-1.5 px-4 text-sm disabled:opacity-60">
        <Minus size={15} />用掉 1 {item.unit}
      </button>
    )}
    {message && <div className="mt-2 flex items-center gap-2 text-xs font-bold text-[var(--primary-strong)]">
      <span role="status">{message}</span>
      {undo && <button type="button" className="min-h-11 px-3 underline" disabled={disabled}
        onClick={() => void run(undo, "已撤销余量消耗")}>撤销</button>}
    </div>}
    {error && <p role="alert" className="mb-0 mt-2 text-xs font-bold text-[var(--danger-strong)]">{error}</p>}
  </>;
}
