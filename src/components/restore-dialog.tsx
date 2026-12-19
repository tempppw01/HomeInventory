"use client";
import { useEffect, useMemo, useState } from "react";
import { DatabaseBackup, ImageIcon, TriangleAlert } from "lucide-react";
import { Modal } from "./views/modals";

const labels = { items: "物品", locations: "空间", shopping: "采购", priceRecords: "价格", members: "成员", tasks: "任务", audits: "盘点", activities: "活动记录", preferences: "家庭偏好" };
type Key = keyof typeof labels;
type Report = Record<Key, number> & {
  preview: boolean;
  updatedLocations: number;
  updatedPreferences: number;
  duplicated: { total: number; examples: { collection: Key; name: string | null }[] };
  skipped: { total: number; examples: { collection: Key; row: number; reason: string }[] };
  truncated: Partial<Record<Key, number>>;
  truncatedTotal: number;
  photos: { referenced: number; missing: number; unchecked: number } | null;
};

async function runRestore(body: string, preview: boolean, signal?: AbortSignal): Promise<Report> {
  const response = await fetch(preview ? "/api/backup/restore/preview" : "/api/backup/restore", {
    method: "POST", headers: { "Content-Type": "application/json" }, body, signal,
  });
  const result = await response.json();
  if (!response.ok || result.preview !== preview) throw new Error(result.error || "无法确认恢复结果，请检查操作记录");
  return result;
}

export function RestoreDialog({ source, onClose, onDone }: { source: { name: string; body: string }; onClose: () => void; onDone: () => void }) {
  const ranges = useMemo(() => {
    const data = JSON.parse(source.body);
    function span(rows: unknown, field: string) {
      if (!Array.isArray(rows)) return "无日期";
      const dates = rows.map(row => row?.[field]).filter((v): v is string =>
        typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) && Number.isFinite(Date.parse(v))
      ).map(v => v.slice(0, 10)).sort();
      return !dates.length ? "无日期" : dates[0] === dates.at(-1) ? dates[0] : dates[0] + " 至 " + dates.at(-1);
    }
    return [["采购日期", span(data.priceRecords, "purchasedAt")], ["物品到期日", span(data.items, "expiryDate")], ["任务日期", span(data.tasks, "dueDate")]];
  }, [source.body]);
  const [report, setReport] = useState<Report>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    runRestore(source.body, true, controller.signal).then(setReport).catch(err => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [source.body]);
  const confirm = async () => {
    if (!report?.preview || saving) return;
    setSaving(true);
    try {
      setReport(await runRestore(source.body, false));
      onDone();
    } catch (err) { setError(err instanceof Error ? err.message : "请核对操作记录后重试"); }
    finally { setSaving(false); }
  };
  const rows = (Object.keys(labels) as Key[]).filter(key => report?.[key] || report?.truncated[key]);
  const complete = report && !report.preview;
  return <Modal title={complete ? "恢复报告" : "预览恢复"} onClose={() => { if (!saving) onClose(); }}>
    <div className="space-y-3 text-sm tabular-nums" aria-live="polite">
      <div className="flex items-center gap-2 break-all"><DatabaseBackup size={18} className="shrink-0 text-[var(--primary)]" />{source.name}</div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <p>正在演练恢复，完成后将回滚全部变更…</p>}
      {report && <>
        <details className="rounded-xl bg-[var(--surface-soft)] p-3 text-xs" open={report.preview}>
          <summary className="cursor-pointer font-bold">源文件日期范围（含重复及跳过项）</summary>
          {ranges.map(([label, value]) => <div key={label} className="mt-2 flex flex-wrap justify-between gap-2"><span>{label}</span><span>{value}</span></div>)}
        </details>
        {report.preview && <p className="muted text-xs">尚未保存。确认时会重新读取数据，最终数量以恢复报告为准。</p>}
        <table className="w-full text-right text-xs">
          <thead className="muted"><tr><th className="text-left">类别</th><th>新增</th><th>更新</th><th>超限</th></tr></thead>
          <tbody>{rows.map(key => {
            const updated = key === "locations" ? report.updatedLocations : key === "preferences" ? report.updatedPreferences : 0;
            return <tr key={key} className="border-b border-[var(--border)]"><th className="py-1.5 text-left">{labels[key]}</th><td>{report[key] - updated}</td><td>{updated}</td><td>{report.truncated[key] || 0}</td></tr>;
          })}</tbody>
        </table>
        <div className="rounded-xl bg-[var(--surface-soft)] p-3 text-xs leading-5">
          跳过重复 {report.duplicated.total} 条，格式错误 {report.skipped.total} 条，超限 {report.truncatedTotal} 条
          {report.duplicated.examples.length > 0 && <details className="mt-1">
            <summary className="cursor-pointer font-semibold">查看重复记录（最多 10 条）</summary>
            {report.duplicated.examples.map((row, index) => <div className="break-all" key={index}>{labels[row.collection]} · {row.name || "未命名"}</div>)}
          </details>}
          {report.skipped.examples.map(row => <div key={row.collection + row.row}>{labels[row.collection]}第 {row.row} 行 · {row.reason}</div>)}
          {report.photos && <div><ImageIcon className="mr-1 inline" size={14} />图片引用 {report.photos.referenced} 个，本地不可用 {report.photos.missing} 个，未检查 {report.photos.unchecked} 个</div>}
        </div>
        {report.preview && (report.updatedLocations + report.updatedPreferences > 0) && <p className="text-xs"><TriangleAlert size={14} className="mr-1 inline" />同名空间的外观、层级或已有家庭偏好可能被更新。</p>}
      </>}
      <div className="flex justify-end gap-2">
        <button className="btn-ghost" disabled={saving} onClick={onClose}>{complete || error ? "关闭" : "取消"}</button>
        {report?.preview && !error && <button className="btn-primary" disabled={saving || !rows.some(key => report[key])} onClick={confirm}>{saving ? "正在恢复…" : "确认合并恢复"}</button>}
      </div>
    </div>
  </Modal>;
}
