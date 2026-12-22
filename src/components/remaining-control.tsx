"use client";

import { Check, Minus, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { LIQUID_LOW_PERCENT } from "@/lib/restock-limits";
import type { Item } from "@/types";
import { request } from "@/components/shared";

export type RemainingItem = Pick<Item, "id" | "name" | "remainingPercent" | "quantity" | "unit" | "updatedAt">;
export type SaveRemaining = (item: RemainingItem, percent: number) => Promise<void>;

export async function saveRemaining(item: RemainingItem, remainingPercent: number) {
  let consumeId: string | null = null;
  const updated = await request<Item>(`/api/items/${item.id}`, {
    method: "PATCH",
    headers: { "x-item-version": item.updatedAt },
    body: JSON.stringify({ remainingPercent }),
  }, response => { consumeId = response.headers.get("x-consume-id"); });
  // 只有服务端实际记录了消耗才撤销流水，避免补回余量时重复计算消耗。
  const undo = consumeId ? () => request(`/api/activity/${consumeId}/undo`, {
    method: "POST", headers: { "x-item-version": updated.updatedAt },
  }) : null;
  return { updated, undo };
}

function clamp(value: number) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

// 瓶身只用来读数。液面与横向轨道共用同一个值，触控不再依赖窄小的瓶身。
function Bottle({ level }: { level: number }) {
  const id = useId();
  const surface = 38 - level * 0.28;
  return <svg viewBox="0 0 28 42" width="25" height="38" aria-hidden="true" className="shrink-0">
    <defs>
      <clipPath id={id}>
        <path d="M9 9h10v2c0 3 5 3 5 8v15q0 4-4 4H8q-4 0-4-4V19c0-5 5-5 5-8Z" />
      </clipPath>
      <linearGradient id={id + "-fill"} x2="0" y2="1">
        <stop stopColor="var(--liquid)" stopOpacity=".65" />
        <stop offset="1" stopColor="var(--liquid)" />
      </linearGradient>
    </defs>
    <path d="M8 6h12v4c0 3 6 3 6 9v15q0 6-6 6H8q-6 0-6-6V19c0-6 6-6 6-9Z"
      stroke="var(--control-border)" strokeWidth="1.4" fill="var(--surface-soft)" />
    <g clipPath={`url(#${id})`}>
      {level > 0 && <path d={`M2 ${surface} q6 -2.8 12 0t12 0V41H2Z`} fill={`url(#${id}-fill)`} />}
      <path d="M7 19v13" stroke="white" strokeWidth="2" strokeLinecap="round" opacity=".55" />
      <path d="M20 18h3m-5 5h5m-3 5h3" stroke="var(--surface-solid)" strokeWidth="1.3" strokeLinecap="round" />
    </g>
    <rect x="6.5" y="1" width="15" height="6.5" rx="2.2" fill="var(--muted)" />
    <path d="M10 3v2.5M14 3v2.5M18 3v2.5" stroke="var(--surface-solid)" strokeLinecap="round" opacity=".5" />
  </svg>;
}

export function RemainingGauge({ value, label = "剩余量", onChange, disabled, onExpand, expanded }: {
  value: number;
  label?: string;
  onChange?: (next: number) => void;
  disabled?: boolean;
  onExpand?: () => void;
  expanded?: boolean;
}) {
  // 部分浏览器在手指刚碰到轨道时就发出 input，之后才判断是滑动页面还是拖动。
  // 拖动中只更新瓶身和滑轨，抬手才展开编辑区。滚动触发 pointercancel 时直接丢弃预览。
  const touch = useRef<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const level = preview ?? clamp(value);
  function endTouch(commit: boolean) {
    const next = touch.current;
    touch.current = null;
    setPreview(null);
    if (commit && next !== null && next !== clamp(value)) onChange?.(next);
  }
  const readout = <>
    <Bottle level={level} />
    <span className="grid gap-0.5 text-left leading-tight">
      <span className="text-[11px] font-medium muted">余量</span>
      <strong className="text-sm tabular-nums">{level}%</strong>
    </span>
  </>;
  const step = (delta: number) => <button type="button" className="level-step"
    aria-label={label + (delta < 0 ? "减少" : "增加") + " 5 个百分点"}
    disabled={disabled || level === clamp(level + delta)} onClick={() => onChange?.(clamp(level + delta))}>
    <span>{delta < 0 ? <Minus size={15} /> : <Plus size={15} />}</span>
  </button>;

  return <div className="level-gauge" data-low={level <= LIQUID_LOW_PERCENT} style={{ "--level": level + "%" } as CSSProperties}>
    {onExpand ? <button type="button" className="level-value" disabled={disabled} aria-expanded={expanded}
      onClick={onExpand} title="选择常用余量">
      {readout}<span className="sr-only">，调整{label}</span>
    </button> :
      <span className="level-value">{readout}</span>}
    {onChange ? <>
      {step(-5)}
      <input className="level-track" aria-label={label} aria-valuetext={level + "%"} type="range"
        min={0} max={100} step={1} value={level} disabled={disabled}
        onPointerDown={(event) => { if (event.pointerType === "touch") touch.current = level; }}
        onPointerUp={() => endTouch(true)} onPointerCancel={() => endTouch(false)}
        onChange={(event) => {
          const next = event.target.valueAsNumber;
          if (touch.current === null) onChange(next);
          else {
            touch.current = next;
            setPreview(next);
          }
        }} />
      {step(5)}
    </> : <span className="level-static" />}
  </div>;
}

export function RemainingControl({ item, onSave, disabled, children }: {
  item: RemainingItem;
  onSave?: SaveRemaining;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState<{ base: RemainingItem; level: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const label = `「${item.name}」剩余量`;
  const changed = draft && draft.level !== clamp(draft.base.remainingPercent);
  const stale = draft && draft.base.updatedAt !== item.updatedAt;
  const expanded = Boolean(draft && onSave);
  const busy = saving || disabled;

  // 底部导航会挡住刚展开的保存按钮，只在展开、且被遮挡时把它带进视口。
  useEffect(() => {
    if (!expanded) return;
    const panel = container.current;
    const nav = document.querySelector(".mobile-bottom-nav");
    const bottom = nav?.getBoundingClientRect().top || window.innerHeight;
    if (panel && panel.getBoundingClientRect().bottom > bottom - 12) {
      panel.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [expanded]);

  function change(level: number) {
    setError("");
    setDraft((current) => ({ base: current?.base ?? item, level }));
  }

  function close() {
    setDraft(null);
    setError("");
    requestAnimationFrame(() => {
      if (document.activeElement === document.body || container.current?.contains(document.activeElement)) {
        container.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
      }
    });
  }

  async function save() {
    if (!onSave || !draft || busy || !changed || stale) return;
    setSaving(true);
    setError("");
    try {
      await onSave(draft.base, draft.level);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请重试");
    } finally {
      setSaving(false);
    }
  }

  return <div className="level-control" ref={container} onKeyDown={(event) => {
    if (!draft || saving) return;
    if (event.key === "Escape") close();
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void save();
    }
  }}>
    <RemainingGauge label={label} value={onSave && draft ? draft.level : item.remainingPercent}
      disabled={busy} onChange={onSave ? change : undefined} expanded={expanded}
      onExpand={onSave ? () => {
        if (!draft) change(clamp(item.remainingPercent));
        else if (!changed) close();
        else container.current?.querySelector<HTMLInputElement>("input")?.focus();
      } : undefined} />
    {!expanded && children}
    {draft && onSave && <div className="mt-1">
      <div className="grid grid-cols-5 gap-1">
        {[0, 25, 50, 75, 100].map((level) =>
          <button type="button" key={level} className="level-preset" aria-pressed={draft.level === level}
            disabled={busy} onClick={() => change(level)}>{level}%</button>)}
      </div>
      {draft.level === 0
        ? <p className="my-2 text-xs muted">仅记录余量，库存数量仍为 {draft.base.quantity} {draft.base.unit}。</p>
        : draft.base.quantity > 1 && <p className="my-2 text-xs muted">
            按 {draft.base.quantity} {draft.base.unit} 折算，约剩 {Number((draft.base.quantity * draft.level / 100).toFixed(2))} {draft.base.unit}
          </p>}
      {stale && !saving ? <p role="alert" className="my-2 text-xs text-[var(--danger-strong)]">记录已更新，最新余量为 {clamp(item.remainingPercent)}%。请取消后重新调整。</p>
        : error && <p role="alert" className="my-2 text-xs text-[var(--danger-strong)]">{error}</p>}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2 text-xs font-bold">
        <span role="status" className="mr-auto tabular-nums muted">{clamp(draft.base.remainingPercent)}% → {draft.level}%</span>
        <button type="button" className="min-h-11 px-2" disabled={saving} onClick={close}>取消</button>
        <button type="button" disabled={!changed || !!stale || busy} onClick={() => void save()}
          className="btn-primary flex min-h-11 items-center gap-1 px-3 disabled:opacity-50">
          <Check size={15} />{saving ? "保存中…" : "保存余量"}
        </button>
      </div>
    </div>}
  </div>;
}
