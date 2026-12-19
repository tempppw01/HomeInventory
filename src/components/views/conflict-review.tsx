import { useEffect, useRef, useState } from "react";
import { GitMerge } from "lucide-react";
import type { ItemDraft } from "../shared";
import type { Location } from "@/types";
import { compareDrafts, type Choices, type Field } from "@/lib/item-conflict";

const labels: Record<Field, string> = {
  name: "名称", category: "分类", type: "类型", quantity: "数量", unit: "单位", price: "单价", locationId: "位置",
  minQuantity: "补货线", remainingPercent: "余量百分比", purchaseDate: "购买日期", expiryDate: "包装有效期",
  openedOn: "开封日期", openDays: "开封后天数", barcode: "条码", lotNumber: "批号", serialNumber: "序列号",
  warrantyUntil: "保修截止", loanedTo: "借给", returnOn: "计划归还", notes: "备注", imageUrl: "照片地址",
  aiSummary: "摘要", aiStorageAdvice: "存放建议", aiUsageAdvice: "使用建议", aiReplenishmentAdvice: "补货建议",
};

export function ConflictReview({ baseline, mine, current, locations, onApply }: {
  baseline: ItemDraft; mine: ItemDraft; current: ItemDraft; locations: Location[]; onApply: (choices: Choices) => void;
}) {
  const [choices, choose] = useState<Choices>({});
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { conflicts, unresolved } = compareDrafts(baseline, mine, current, choices);
  const show = (key: Field, row: ItemDraft) => {
    const value = row[key];
    if (value === "") return "未填写";
    if (key === "locationId") return locations.find(l => l.id === value)?.name || value;
    if (key === "type") return value === "DURABLE" ? "耐用品" : "消耗品";
    if (key === "quantity") return value + " " + row.unit;
    return value;
  };
  return <section className="rounded-xl border border-[var(--border)] p-3 text-sm">
    <h3 ref={heading} tabIndex={-1} className="m-0 flex items-center gap-2"><GitMerge size={17} />其他设备已更新物品</h3>
    <p className="muted text-xs">最新库存 {show("quantity", current)} · {show("locationId", current)}。{conflicts.length ? "请选择有分歧的值，其余改动会自动合并。" : "修改的字段没有冲突，可以合并双方的改动。"}</p>
    {conflicts.map(key => <fieldset key={key} className="mb-3 min-w-0 border-0 p-0">
      <legend className="mb-1 break-all font-bold">{labels[key]} <span className="muted text-xs font-normal">原值 {show(key, baseline)}</span></legend>
      <div className="grid grid-cols-2 gap-2">{(["current", "mine"] as const).map(option =>
        <label key={option} className="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-2 text-xs" style={{ borderColor: choices[key] === option ? "var(--primary)" : "var(--border)" }}>
          <input type="radio" name={"resolve-" + key} checked={choices[key] === option} onChange={() => choose(old => ({ ...old, [key]: option }))} />
          <span className="break-all">{option === "mine" ? "我的输入" : "最新值"}<strong className="mt-1 block">{show(key, option === "mine" ? mine : current)}</strong></span>
        </label>)}</div>
    </fieldset>)}
    <button type="button" className="btn-ghost w-full" disabled={unresolved.length > 0} onClick={() => onApply(choices)}>{unresolved.length ? "还有 " + unresolved.length + " 项待选择" : "合并到表单并核对"}</button>
  </section>;
}
