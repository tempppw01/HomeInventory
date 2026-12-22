"use client";

import { CheckCircle2, CircleAlert, Info, LoaderCircle, Package, ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SCAN_CONSUME_BLOCKER_MESSAGE, scanConsumeBlocker } from "@/lib/item-metrics";

type ScanItem = { id: string; name: string; category: string; type: "DURABLE" | "CONSUMABLE"; quantity: number; unit: string; location: { name: string } | null };

/**
 * 这一次页面加载该用哪个 requestId。
 *
 * 服务端本来就按 requestId 去重(同一个号只扣一次、回上次的结果),所以关键是**什么时候该沿用**:
 *   · **重新加载**同一页(手机锁屏、切到别的 app 再回来,浏览器常把标签丢掉重载)→ 沿用上一次那个号,
 *     于是不会再扣一件(2026-11-29 实测:3 个 → 首次扫码 2 个 → 刷新一下变 1 个,用户没扫第二下);
 *   · **新的一次扫码**是新导航 → 生成新号,否则真扫码反而不减库存。
 * sessionStorage 是「这个标签页」范围:换设备、换浏览器都拿不到,不会把两台机器的扫码混成一次。
 */
function scanRequestIdFor(itemId: string): string {
  const storageKey = `guiwu:scan-consume:${itemId}`;
  try {
    const navigation = typeof performance !== "undefined"
      ? (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)
      : undefined;
    const isReload = navigation?.type === "reload";
    const saved = sessionStorage.getItem(storageKey);
    if (isReload && saved) return saved;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem(storageKey, fresh);
    return fresh;
  } catch {
    // 隐私模式 / 存储被禁:退化成每次新号(宁可偶尔重复扣,也不要因为一段异常整页打不开)
    return crypto.randomUUID();
  }
}

export function ConsumeScan({ item }: { item: ScanItem }) {
  const started = useRef(false);
  const requestId = useRef<string | null>(null);
  // 这个页面只会「减 1 件」,所以液体和耐用品都不该走按件消耗 —— 而它渲染标题时就已经知道这件事了。
  // 实测(2026-11-27,v0.1.101):液体先说明再动手,耐用品却照发 POST /api/public/consume,
  // 服务端按设计回 409「耐用品不能通过扫码消耗」:控制台留下一条 409,页面上是红字错误态。
  // 现在判定与文案都取自服务端同一份纯函数(scanConsumeBlocker),两边不会再走散。
  const blocker = scanConsumeBlocker(item);
  const [status, setStatus] = useState<"loading" | "success" | "error" | "notice">(blocker ? "notice" : "loading");
  const [message, setMessage] = useState(blocker ? SCAN_CONSUME_BLOCKER_MESSAGE[blocker] : "正在登记消耗...");
  const [remaining, setRemaining] = useState(item.quantity);
  const [consumed, setConsumed] = useState<number | null>(null);

  useEffect(() => {
    if (started.current || blocker) return;
    started.current = true;
    const scanRequestId = requestId.current ||= scanRequestIdFor(item.id);
    fetch("/api/public/consume", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: item.id, requestId: scanRequestId }) })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "扫码消耗失败");
        setRemaining(Number(result.item?.quantity ?? Math.max(0, item.quantity - 1)));
        setStatus("success");
        // 服务端会告诉我们这一次到底扣没扣:重新打开同一页(手机锁屏、切走再回来,浏览器
        // 常把标签丢掉重载)不该再扣一件,那时 consumed 是 0 —— 文案也必须这么说,
        // 不能一边显示「扫码前 2 · 扫码后 2」一边说「已消耗 1 个」。
        setConsumed(Number(result.consumed ?? (result.duplicate ? 0 : 1)));
        setMessage(result.duplicate ? "这一次没有重复扣减(上一次已经记过了)" : `已消耗 1 ${item.unit}`);
      })
      .catch((error) => {
        setStatus("error");
        setMessage(error instanceof Error ? error.message : "扫码消耗失败");
      });
  }, [item.id, item.quantity, item.unit, blocker]);
  return <main className="mx-auto flex min-h-screen max-w-md items-center px-4 py-10"><article className="surface w-full rounded-[32px] p-7 text-center sm:p-9">
    <div className="mx-auto grid size-16 place-items-center rounded-3xl" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}><ScanLine size={30} /></div>
    <p className="mb-0 mt-5 text-xs font-bold tracking-widest muted">家庭库存 · 扫码消耗</p>
    <h1 className="mb-0 mt-2 text-3xl font-black">{item.name}</h1>
    <p className="mb-0 mt-2 text-sm muted">{item.category}{item.location ? ` · ${item.location.name}` : ""}</p>
    <div className="mx-auto mt-7 flex max-w-xs items-center justify-center gap-3 rounded-2xl p-4" style={{ background: "var(--surface-soft)" }}><Package size={20} style={{ color: "var(--primary)" }} /><span className="text-sm">扫码前 {item.quantity} {item.unit} · {consumed === 0 ? `仍是 ${remaining} ${item.unit}` : `扫码后 ${status === "success" ? `${remaining} ${item.unit}` : "—"}`}</span></div>
    <div role="status" className="mt-7 flex items-center justify-center gap-2 text-sm font-bold" style={{ color: status === "success" ? "var(--success)" : status === "error" ? "var(--danger-strong)" : status === "notice" ? "var(--warning-strong)" : "var(--primary-strong)" }}>{status === "loading" ? <LoaderCircle size={18} className="animate-spin" /> : status === "success" ? <CheckCircle2 size={18} /> : status === "notice" ? <Info size={18} /> : <CircleAlert size={18} />}{message}</div>
    <p className="mb-0 mt-6 text-xs leading-5 muted">{blocker ? "此页面无需登录。这类物品不按件消耗,扫这里只能看到这段说明。" : `此页面无需登录。请只扫描“消耗1${item.unit}”二维码；查看详情请扫描另一枚二维码。`}</p>
  </article></main>;
}
