"use client";

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { addDismissed, clearDismissed, filterDismissed, insightKey, persistDismissed, readDismissed } from "@/lib/insight-dismiss";
import { LoaderCircle, RotateCcw, Sparkles, X } from "lucide-react";
import { ReadOnlyContext } from "@/components/shared";

async function jsonRequest<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...options?.headers } });
  const text = await response.text();
  const body = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(body.error || "操作失败");
  return body;
}


type Insight = {
  title: string;
  detail: string;
  action?: string;
  itemId?: string;
  itemName?: string;
  kind?: "restock" | "open";
};
type Payload = { headline: string; insights: Insight[]; generatedAt: string; model: string; cached: boolean };

/**
 * 概览页的「AI 本周建议」。
 * 打开页面后在空闲时自动请求;失败时保留可重试入口,不阻断概览主流程。
 */
export function AiInsightsCard({ aiAvailable, onRestock, onOpenItem }: { aiAvailable: boolean; onRestock: (itemId: string) => void; onOpenItem: (itemId: string) => void }) {
  // 只读账号看得到建议,但「加到采购清单」是写操作(POST /api/purchases 一类的接口会 403)——
  // 同一颗按钮换成本角色做得到的动作:去看这件物品。
  const readOnly = useContext(ReadOnlyContext);
  const canRestock = (insight: { kind?: string }) => insight.kind === "restock" && !readOnly;
  // 被忽略的建议只存在本机:它们本来就是「这台设备上不想再看到」。
  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() => (typeof window === "undefined" ? [] : readDismissed(() => localStorage.getItem("home-inventory-dismissed-insights"))));
  const [dismissStatus, setDismissStatus] = useState("");
  const dismissInsight = (insight: { kind?: string; title: string; detail?: string; itemId?: string | null }) => {
    setDismissStatus(`已忽略建议：${insight.title}`);
    setDismissedKeys((current) => {
      const next = addDismissed(current, insightKey(insight));
      if (!persistDismissed((value) => localStorage.setItem("home-inventory-dismissed-insights", value), next)) {
        setDismissStatus("本次忽略仅在当前页面有效；浏览器不允许保存到本机");
      }
      return next;
    });
  };
  // 一次收掉全部可见建议。只有一条时不显示这个按钮 —— 那条自带的 × 就够了。
  const dismissAllVisible = (insights: Array<{ kind?: string; title: string; detail?: string; itemId?: string | null }>) => {
    setDismissStatus(`已忽略 ${insights.length} 条建议`);
    setDismissedKeys((current) => {
      let next = current;
      for (const insight of insights) next = addDismissed(next, insightKey(insight));
      if (!persistDismissed((value) => localStorage.setItem("home-inventory-dismissed-insights", value), next)) {
        setDismissStatus("本次忽略仅在当前页面有效；浏览器不允许保存到本机");
      }
      return next;
    });
  };

  const restoreInsights = () => {
    setDismissStatus("已恢复所有忽略的建议");
    setDismissedKeys([]);
    if (!clearDismissed(() => localStorage.removeItem("home-inventory-dismissed-insights"))) {
      setDismissStatus("已在当前页面恢复建议，但浏览器不允许更新本机保存状态");
    }
  };
  const [payload, setPayload] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const loadInsights = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const data = await jsonRequest<Payload>("/api/ai/insights", { headers: { "x-background": "1" } });
      if (requestId.current === currentRequest) {
        setPayload(data);
        setHasLoaded(true);
      }
    } catch (cause) {
      if (requestId.current === currentRequest) {
        setError(cause instanceof Error ? cause.message : "暂时无法生成建议,请检查网络后重试。");
        setHasLoaded(true);
      }
    } finally {
      if (requestId.current === currentRequest) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!aiAvailable) return;
    let alive = true;
    // 放到空闲时段再请求,别和首屏数据抢带宽。
    const run = () => { if (alive) void loadInsights(); };
    const idle = typeof window !== "undefined" && "requestIdleCallback" in window
      ? window.requestIdleCallback(run, { timeout: 3000 })
      : setTimeout(run, 1200);
    return () => {
      alive = false;
      requestId.current += 1;
      if (typeof window !== "undefined" && "cancelIdleCallback" in window) window.cancelIdleCallback(idle as number);
      else clearTimeout(idle as ReturnType<typeof setTimeout>);
    };
  }, [aiAvailable, loadInsights]);

  if (!aiAvailable) return null;

  // 这一屏里还剩几条可见建议:「全部标为已读」按钮、列表、空态文案三处共用同一份,
  // 免得各自调一遍 filterDismissed,还可能算出不一致的结果。
  const visible = payload ? filterDismissed(payload.insights, dismissedKeys) : [];

  return (
    <section
      // 概览页把这张卡与「最近更新」放进同一行网格,默认会被拉到与其等高,
      // 实测留下约 190px 空白(内容 304px,卡片被撑到 495px)。self-start 让它按内容收口。
      className="surface self-start rounded-[28px] p-5"
      aria-label="AI 本周建议"
    >
      <div className="flex items-center gap-2">
        <span className="grid size-8 place-items-center rounded-xl" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}>
          <Sparkles size={16} />
        </span>
        <b className="text-sm">AI 本周建议</b>
        <span className="ml-auto text-[11px] muted">{loading ? "正在看家里的情况…" : payload ? (payload.cached ? "已更新" : "刚刚生成") : "暂时无法更新"}</span>
      </div>

      {loading && !payload && (
        <div className="mt-4 space-y-2" role="status" aria-live="polite" aria-atomic="true">
          <span className="sr-only">正在分析库存并生成本周建议</span>
          <div className="h-3 w-2/3 rounded-full" aria-hidden="true" style={{ background: "var(--surface-soft)" }} />
          <div className="h-3 w-full rounded-full" aria-hidden="true" style={{ background: "var(--surface-soft)" }} />
          <div className="h-3 w-5/6 rounded-full" aria-hidden="true" style={{ background: "var(--surface-soft)" }} />
        </div>
      )}

      {error && hasLoaded && (
        <div className="mt-3 rounded-2xl p-3" role="alert" style={{ background: "var(--surface-soft)" }}>
          <p className="mb-2 text-sm [overflow-wrap:anywhere]">{payload ? `更新失败,仍显示上次建议。${error}` : error}</p>
          <button type="button" onClick={() => { setDismissStatus(""); void loadInsights(); }} disabled={loading} className="tap-target inline-flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-bold disabled:opacity-60" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}>
            {loading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <RotateCcw size={15} aria-hidden="true" />}{loading ? "重试中…" : "重试"}
          </button>
        </div>
      )}

      {payload && (
        <div role="region" aria-label="本周 AI 建议" aria-live={loading ? "polite" : undefined} aria-atomic="false" aria-busy={loading}>
          <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{dismissStatus || (loading ? "正在更新本周建议" : "")}</span>
          {/* 窄屏竖排:「全部标为已读」与摘要并排时,390px 下摘要只剩 206px,一句话被折成两行;
              桌面仍保持左右两端对齐。 */}
          <div className="mt-3 flex flex-col items-start gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <p className="mb-0 text-sm font-bold">{payload.headline}</p>
            {visible.length > 1 && (
              <button
                type="button"
                onClick={() => dismissAllVisible(visible)}
                className="tap-target inline-flex min-h-9 shrink-0 items-center rounded-full px-2 text-xs font-bold muted transition-colors hover:bg-[var(--surface-soft)]"
                aria-label="把这周的建议全部标为已读"
              >
                全部标为已读
              </button>
            )}
          </div>
          <ul className="mt-3 space-y-2.5">
            {visible.map((insight, index) => (
              <li key={`${insight.title}-${index}`} className="relative flex gap-2.5 pr-7">
                <span className="mt-1 size-1.5 shrink-0 rounded-full" style={{ background: "var(--primary)" }} />
                <span className="min-w-0 flex-1">
                  <b className="text-sm">{insight.title}</b>
                  <span className="block text-xs leading-5 muted">{insight.detail}</span>
                  {insight.itemId && (
                    <button
                      type="button"
                      onClick={() => (canRestock(insight) ? onRestock(insight.itemId!) : onOpenItem(insight.itemId!))}
                      className="tap-target mt-1.5 inline-flex min-h-9 items-center rounded-full px-2.5 text-xs font-bold"
                      style={{ background: "var(--primary-soft)", color: "var(--primary)" }}
                    >
                      {canRestock(insight) ? "加到采购清单" : "看看这件"}
                    </button>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => dismissInsight(insight)}
                  className="tap-target absolute right-0 top-0 grid size-7 place-items-center rounded-lg opacity-45 transition hover:opacity-100"
                  aria-label={`忽略这条建议:${insight.title}`}
                  title="不再提示这条建议"
                >
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
          {visible.length === 0 && (
            <p className="mb-0 mt-3 text-xs muted">这周的建议都收起来了。</p>
          )}
          {dismissedKeys.length > 0 && (
            <button
              type="button"
              onClick={restoreInsights}
              className="tap-target mt-2 inline-flex min-h-9 items-center rounded-full px-2.5 text-xs font-bold muted"
            >
              {/* 不写「N 条」:这个记录是本机的历史累计,里面有前几周留下的键,
                  说出来会与当前这屏剩下的条数对不上。 */}
              恢复被收起的建议
            </button>
          )}
        </div>
      )}
    </section>
  );
}