"use client";

import { Check, ClipboardCheck, Package, QrCode } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { Item, Location } from "@/types";
import { useConfirm } from "@/components/confirm-dialog";
import { ContextMenu, useContextMenu, type ContextMenuItem } from "@/components/context-menu";
import { copyToClipboard } from "@/lib/clipboard";
import { CheckCircle2, ClipboardCopy, Undo2 } from "lucide-react";
import { QrScannerModal, normalizeScannedCode } from "@/components/qr-scanner";
import { Empty, ListRow, Metric, Panel, Screen, Toolbar } from "@/components/ui-kit";
import { csvStringify, withBom } from "@/lib/csv";
import { AUDIT_HEADER, auditCsvRows, auditRows, auditSummaryText } from "@/lib/audit-export";
import { auditTrend, auditTrendText } from "@/lib/audit-trend";
import { MonthlyBars } from "@/components/charts";
import { ReadOnlyContext, request } from "../shared";
import { isCountUnit } from "@/lib/item-metrics";
import { localDateString } from "@/lib/local-date";
/** 核对表的一行:右键给出「确认 / 取消确认 / 复制编号」,与物品卡片的交互保持一致。 */
function AuditRow({ item, checked, onToggle, trailing }: { item: Item; checked: boolean; onToggle: () => void; trailing: React.ReactNode }) {
  const context = useContextMenu();
  const copyCode = () => { void copyToClipboard(item.itemCode || item.id); };
  const contextItems: ContextMenuItem[] = [
    checked ? { label: "取消确认", icon: Undo2, onClick: onToggle } : { label: "确认这件", icon: CheckCircle2, onClick: onToggle },
    { label: "复制物品编号", icon: ClipboardCopy, onClick: copyCode },
  ];
  return (
    <>
      <div onContextMenu={context.onContextMenu}>
        <ListRow
          icon={checked ? Check : Package}
          active={checked}
          onClick={onToggle}
          title={item.name}
          meta={`${item.itemCode || item.id} · ${item.location?.name || "未设置位置"}`}
          trailing={trailing}
        />
      </div>
      <ContextMenu menu={context.menu} items={contextItems} onClose={context.close} />
    </>
  );
}

export function AuditView({ items, locations, onRefresh, onToast }: { items: Item[]; locations: Location[]; onRefresh: () => Promise<void>; onToast: (message: string) => void }) {
  const readOnly = useContext(ReadOnlyContext);
  const askConfirm = useConfirm();
  const storageKey = "home-inventory-audit-confirmed-v1";
  const historyKey = "home-inventory-audit-history-v1";
  const [confirmed, setConfirmed] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try { return new Set(JSON.parse(localStorage.getItem(storageKey) || "[]")); } catch { return new Set(); }
  });
  const [scanValue, setScanValue] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [adjust, setAdjust] = useState<Item | null>(null);
  const [corrections, setCorrections] = useState<{ before: Item; after: Item; reason: string; checked: boolean }[]>([]);
  const [actual, setActual] = useState("");
  const [reason, setReason] = useState("盘点纠正");
  const [finished, setFinished] = useState(false);
  const [working, setWorking] = useState(false);
  const [locationId, setLocationId] = useState("ALL");
  const [auditPage, setAuditPage] = useState(1);
  const [history, setHistory] = useState<{ at: string; total: number; confirmed: number; locationName: string }[]>(() => {
    if (typeof window === "undefined") return [];

    try { return JSON.parse(localStorage.getItem(historyKey) || "[]"); } catch { return []; }
  });
  // 盘点历史优先读服务端:此前只存 localStorage,换设备或清缓存就丢。
  //
  // 但「服务端没有记录」时保留本机历史这件事必须**说出来**(实测 2026-11-28):
  // 同一个账号、同一个服务端(0 条盘点记录),一个浏览器里有本机历史、另一个是干净的 ——
  // 前者显示「最近盘点:11/20 · 1/9 件」还画了趋势图,后者显示「第一次盘点?先扫一个二维码试试」。
  // 两边都像在陈述事实,谁也没说自己的历史是从哪来的。
  // 所以这里额外记住「服务端到底几条」,渲染时把「仅本机」的那份如实标出来。
  const [serverAudits, setServerAudits] = useState<number | null>(null);
  const [historyChecked, setHistoryChecked] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/audits", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json();
        if (cancelled || !Array.isArray(body.audits)) return;
        setServerAudits(body.audits.length);
        if (!body.audits.length) return; // 服务端还没有记录时,保留本地历史(下面会标明它只在本机)
        setHistory(body.audits.slice(0, 20));
      } catch {
        // 网络不可用时保持本地历史,不影响盘点流程(下面同样会标明它没跟服务端核对过)
      } finally {
        if (!cancelled) setHistoryChecked(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 这份历史只在本机(服务端没有,或这次没读到)—— 文案必须与「服务端有记录」区分开。
  // 读之前(historyChecked=false)先不下结论,免得首帧闪一句「仅本机」再变回正常。
  const historyOnDeviceOnly = historyChecked && history.length > 0 && (serverAudits === null || serverAudits === 0);
  const historyNote = !historyOnDeviceOnly
    ? null
    : serverAudits === null
      ? "这些盘点记录目前只在这台设备的浏览器里 —— 这次没从服务器读到,换台设备可能看不到。"
      : "这些盘点记录目前只在这台设备的浏览器里 —— 服务器上没有对应的盘点记录,换台设备看不到。";

  // 历史盘点趋势:只在有两次以上记录时画,一个点看不出走势。
  const trend = auditTrend(history);
  const trendText = auditTrendText(trend);
  const scopedItems = locationId === "ALL" ? items : items.filter((item) => item.locationId === locationId);
  const visibleScopedItems = scopedItems.slice(0, auditPage * 40);
  const scopeName = locationId === "ALL" ? "全部空间" : locations.find((location) => location.id === locationId)?.name || "当前空间";

  const validConfirmed = new Set([...confirmed].filter((id) => items.some((item) => item.id === id)));
  const updateConfirmed = (next: Set<string>) => {
    setConfirmed(next);
    localStorage.setItem(storageKey, JSON.stringify([...next]));
  };
  const toggle = (id: string) => {
    const next = new Set(validConfirmed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateConfirmed(next);
  };
  const unconfirmed = scopedItems.filter((item) => !confirmed.has(item.id));
  const confirmedCount = scopedItems.filter((item) => confirmed.has(item.id)).length;
  const progressPercent = scopedItems.length ? (confirmedCount / scopedItems.length) * 100 : 0;
  // 导出本次盘点结果:盘完想留个记录、或把「哪些没找到」发给家人,都需要一个出口。
  const exportAudit = () => {
    const rows = auditRows(scopedItems.map((item) => ({
      id: item.id, itemCode: item.itemCode, name: item.name, category: item.category,
      type: item.type, quantity: item.quantity, unit: item.unit,
      expiryDate: item.expiryDate, locationPath: item.location?.name ?? null,
    })), confirmed);
    const csv = withBom(csvStringify(AUDIT_HEADER, auditCsvRows(rows)));
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `归物-盘点结果-${localDateString()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onToast(auditSummaryText(rows.length, confirmed.size) + ",已导出");
  };

  const restart = () => { void askConfirm("重新开始本次盘点?当前确认记录会清空。", { title: "重新开始盘点", confirmLabel: "重新开始", tone: "danger" }).then((ok) => { if (ok) {setCorrections([]); updateConfirmed(new Set());} }); };
  const handleScan = (raw = scanValue): "matched" | "duplicate" | "unknown" => {
    const value = normalizeScannedCode(raw);
    if (!value) return "unknown";
    const matches = scopedItems.filter(row => row.barcode === value);
    if (matches.length > 1) { onToast("该条码有多个批次，请扫描单件标签或手动核对。"); return "unknown"; }
    const match = matches[0] ?? scopedItems.find((item) => item.id === value || item.itemCode?.toLowerCase() === value.toLowerCase());
    if (!match) { onToast("没有找到这个物品,请检查二维码或编号"); return "unknown"; }
    if (confirmed.has(match.id)) { onToast(`${match.name} 已确认,无需重复盘点`); setScanValue(""); return "duplicate"; }
    updateConfirmed(new Set([...confirmed, match.id]));
    setScanValue("");
    onToast(`已确认:${match.name}`);
    return "matched";
  };
  const handleUnconfirmed = async (action: "empty" | "lost") => {
    if (!unconfirmed.length || working) return;
    const actionLabel = action === "empty" ? "标记为已耗尽并从列表隐藏" : "移入回收站";
    if (!(await askConfirm(`确定将 ${unconfirmed.length} 件未确认物品${actionLabel}吗?此操作仅影响未确认物品。`, { title: "处理未确认物品", confirmLabel: "继续处理", tone: "danger" }))) return;
    setWorking(true);
    try {
      await Promise.all(unconfirmed.map((item) => request(`/api/items/${item.id}`, action === "empty"
        ? { method: "PATCH", body: JSON.stringify({ quantity: 0 }) }
        : { method: "DELETE", body: JSON.stringify({}) })));
      localStorage.removeItem(storageKey);
      updateConfirmed(new Set());
      await onRefresh();
      onToast(action === "empty" ? "未确认物品已标记为耗尽" : "未确认物品已移入回收站");
    } catch (error) { onToast(error instanceof Error ? error.message : "处理未完成,请重试"); }
    finally { setWorking(false); }
  };
  const finish = () => {
    const entry = { at: new Date().toISOString(), total: scopedItems.length, confirmed: scopedItems.filter((item) => confirmed.has(item.id)).length, locationName: locationId === "ALL" ? "全部空间" : locations.find((location) => location.id === locationId)?.name || "当前空间" };
    const nextHistory = [entry, ...history].slice(0, 5);
    setHistory(nextHistory);
    localStorage.setItem(historyKey, JSON.stringify(nextHistory));
    // 同时写服务端:换设备也能看到「最近盘点」。失败不阻塞流程(本地仍然有记录)。
    // 失败不阻塞流程(本地仍留记录),但**必须说出来**:否则这条记录只在这台设备上,
    // 换设备或清缓存后就没了,而用户毫不知情(实测拦掉这个请求时界面一声不响)。
    void fetch("/api/audits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(entry) })
      .then((response) => {
        if (!response.ok) throw new Error(`服务器返回 ${response.status}`);
        // 服务端确实收下了:这一条不再是「只在本机」的,把计数抬上去,
        // 免得上面那句「只在这台设备的浏览器里」一直挂着(它现在是服务端也有的记录)。
        setServerAudits((count) => (typeof count === "number" ? count + 1 : count));
      })
      .catch((error) => onToast(`本次盘点只在本机留了记录:同步到服务端失败(${error instanceof Error ? error.message : "网络问题"})。换设备或清缓存后就看不到它了。`));
    setCorrections([]);
    setFinished(true);
    if (!unconfirmed.length) localStorage.removeItem(storageKey);
  };

  if (finished) return (
    <Screen
      title="本次盘点完成"
      description={unconfirmed.length ? "还有一些物品等你决定怎么处理。" : "全部物品均已核对,家里井井有条。"}
      actions={<button className="btn-ghost min-h-11" onClick={() => setFinished(false)}>返回盘点</button>}
    >
      <Panel>
        <div className="flex items-start gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}><ClipboardCheck size={24} /></span>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-lg font-black">已确认 {confirmedCount} / {scopedItems.length} 件</h2>
            <p className="mb-0 mt-1 text-sm leading-6 muted">{unconfirmed.length ? `${unconfirmed.length} 件尚未确认,可继续核对或集中处理。` : "没有遗漏,辛苦啦。"}</p>
          </div>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-4 border-t pt-4" style={{ borderColor: "var(--hairline)" }}>
          <Metric label="已确认" value={confirmedCount} hint={`共 ${scopedItems.length} 件`} tone="success" />
          <Metric label="未确认" value={unconfirmed.length} tone={unconfirmed.length ? "warning" : "neutral"} />
        </div>
        {unconfirmed.length > 0 && <div className="mt-4 border-t pt-4" style={{ borderColor: "var(--hairline)" }}><Toolbar><button onClick={() => void handleUnconfirmed("empty")} disabled={working || readOnly} className="btn-ghost min-h-11 text-amber-700">标记未确认项耗尽</button><button onClick={() => void handleUnconfirmed("lost")} disabled={working || readOnly} className="btn-ghost min-h-11 text-red-500">未确认项移入回收站</button></Toolbar></div>}
      </Panel>
    </Screen>
  );

  return (
    <Screen
      title="家庭盘点"
      description="扫码或点一下,把家里的东西挨个核对一遍。"
      actions={<button className="btn-primary flex min-h-11 items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50" onClick={finish} disabled={readOnly} title={readOnly ? "只读账号不能结束盘点" : undefined}><Check size={16} />结束盘点</button>}
    >
      {!readOnly && corrections.length > 0 && <Panel title="本页最近调整" description="每件保留最后一次，可在结束本次盘点前撤销。刷新或离开后清空。">
        {corrections.map(({before, after, reason, checked}) => <div key={before.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{before.name} · {reason} · {before.quantity} → {after.quantity} {after.unit}</span>
          <button disabled={working} className="btn-ghost min-h-11" onClick={async () => {
            if (!await askConfirm(before.name + " 将恢复到 " + before.quantity + before.unit, {title:"撤销盘点调整", confirmLabel:"恢复库存"})) return;
            setWorking(true);
            try {
              await request("/api/items/" + before.id, {method:"PATCH", headers:{"x-item-version":after.updatedAt}, body:JSON.stringify({quantity:before.quantity, auditReason:"撤销盘点调整"})});
              setCorrections(rows => rows.filter(r => r.before.id !== before.id));
              const next = new Set(confirmed);
              if (checked) next.add(before.id); else next.delete(before.id);
              updateConfirmed(next);
              onToast("已恢复盘点前的数量");
            } catch (error) { onToast(error instanceof Error ? error.message : "撤销失败"); }
            finally { setWorking(false); await onRefresh(); }
          }}>撤销调整</button>
        </div>)}
      </Panel>}
      <Panel
        title="盘点总览"
        description={history[0] ? `${historyOnDeviceOnly ? "本机记录的最近一次盘点" : "最近盘点"}:${new Date(history[0].at).toLocaleDateString("zh-CN")} · ${history[0].confirmed}/${history[0].total} 件 · ${history[0].locationName}` : "第一次盘点?先扫一个二维码试试。"}
        actions={<><button onClick={exportAudit} className="inline-flex min-h-11 items-center px-2 text-xs font-bold" style={{ color: "var(--primary)" }}>导出结果</button><button onClick={restart} className="inline-flex min-h-11 items-center px-2 text-xs font-bold muted transition-colors hover:text-[var(--foreground)] sm:min-h-10">重新开始</button></>}
      >
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {/* 「进度 X / Y」必须是一段完整文本(验收套件按文案断言,innerText/textContent 都要能命中),
              所以这里不用 Metric 拆成 label/value 两个块,只借它的排版尺度。 */}
          <div className="min-w-0">
            <div className="text-2xl font-black leading-none tabular-nums" style={{ color: "var(--primary)" }}>
              <span className="align-baseline text-xs font-bold muted">进度</span>{" "}
              {confirmedCount} / {scopedItems.length}
            </div>
          </div>
          <Metric label="未确认" value={unconfirmed.length} tone={unconfirmed.length ? "warning" : "success"} hint={unconfirmed.length ? "继续核对或统一处理" : "没有遗漏"} />
          <Metric label="当前范围" value={scopeName} hint={locationId === "ALL" ? undefined : "仅当前空间"} />
        </div>
        {historyNote && (
          <p className="mb-0 mt-3 text-xs leading-5" style={{ color: "var(--warning, #b45309)" }} role="note">{historyNote}</p>
        )}
        {trend.length >= 2 && (
          <div className="mt-4 border-t pt-3" style={{ borderColor: "var(--hairline)" }}>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="text-xs font-bold muted">近几次盘点的核对率</span>
              {trendText && <span className="text-[11px] muted">{trendText}</span>}
            </div>
            <MonthlyBars points={trend.map((row) => ({ label: row.label, value: row.value }))} ariaLabel="近几次盘点的核对率" height={90} valueFormatter={(value) => `${value}%`} />
            {/* 最近几次盘点的明细:趋势图只能看走势,想看「哪天盘了多少」还得有列表。 */}
            {history.length > 0 && (
              <ul className="m-0 mt-3 list-none space-y-1.5 p-0 border-t pt-3" style={{ borderColor: "var(--hairline)" }} aria-label="最近盘点记录">
                {history.slice(0, 6).map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="flex items-baseline justify-between gap-3 text-xs">
                    <span className="shrink-0 muted">{new Date(entry.at).toLocaleDateString("zh-CN")}</span>
                    <span className="min-w-0 flex-1 truncate">{entry.locationName}</span>
                    <span className="shrink-0 tabular-nums font-bold">
                      {entry.confirmed}/{entry.total}
                      {entry.total > 0 && <span className="ml-1 font-normal muted">{Math.round((entry.confirmed / entry.total) * 100)}%</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="mt-4 h-2 overflow-hidden rounded-full" style={{ background: "var(--surface-soft)" }}>
          <div className="h-full rounded-full transition-[width] duration-300" style={{ transitionTimingFunction: "var(--ease-out)", width: `${progressPercent}%`, background: "var(--primary)" }} />
        </div>
      </Panel>

      <Panel title="扫码或输入编号" description="手机用相机、电脑用屏幕共享识别二维码;也可以直接输入物品编号。">
        <Toolbar>
          <button type="button" onClick={() => setScannerOpen(true)} className="btn-primary flex min-h-11 shrink-0 items-center gap-2 px-3" aria-label="扫码盘点" title="手机用相机、电脑用屏幕共享识别二维码"><QrCode size={17} />扫码</button>
          <form className="flex min-w-0 flex-1 gap-2" onSubmit={(event) => { event.preventDefault(); handleScan(); }}>
            <input value={scanValue} onChange={(event) => setScanValue(event.target.value)} className="input min-w-0 flex-1" placeholder="输入物品编号,或点左侧扫码" aria-label="输入物品编号或点左侧扫码盘点" />
            <button type="submit" className="btn-primary min-h-11 shrink-0 px-3">确认</button>
          </form>
        </Toolbar>
      </Panel>

      {scannerOpen && <QrScannerModal onClose={() => setScannerOpen(false)} onDetect={handleScan} />}

      <Panel
        title="核对表"
        description={scopedItems.length ? `当前范围共 ${scopedItems.length} 件,已确认 ${confirmedCount} 件。` : undefined}
        actions={
          <label className="flex shrink-0 items-center gap-2 text-xs font-bold muted">
            盘点范围
            <select className="input w-auto py-1.5 text-xs" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
              <option value="ALL">全部空间</option>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
        }
      >
        {scopedItems.length ? visibleScopedItems.map((item) => {
          const checked = confirmed.has(item.id);
          return (
            <div key={item.id}>
            <AuditRow
              item={item}
              checked={checked}
              onToggle={() => toggle(item.id)}
              trailing={<span className="flex shrink-0 items-center gap-2"><span className="text-xs font-bold muted">{item.quantity}{item.unit}</span>{checked && <Check size={15} strokeWidth={3} style={{ color: "var(--primary)" }} />}</span>}
            />
            {!readOnly && <div className="mb-2 flex flex-wrap justify-end gap-2">
              {adjust?.id !== item.id ? <button className="btn-ghost min-h-11 text-xs" disabled={working} onClick={() => {setAdjust(item); setActual(String(item.quantity)); setReason("盘点纠正");}} aria-label={"调整实数 · " + item.name}>调整实数</button> :
              <form className="grid w-full gap-3 rounded-xl bg-[var(--surface-soft)] p-3 text-sm sm:grid-cols-2" onSubmit={async event => {
                event.preventDefault(); if (working || !actual.trim()) return;
                const quantity = Number(actual);
                if (!Number.isFinite(quantity) || quantity < 0 || quantity > 999999 || (isCountUnit(adjust.unit) && !Number.isInteger(quantity))) return;
                if (!await askConfirm(adjust.name + " · " + adjust.quantity + " → " + quantity + " " + adjust.unit + " · " + reason, {title:"确认盘点差异",confirmLabel:"更新库存"})) return;
                setWorking(true);
                try {
                  const after = await request<Item>("/api/items/" + item.id,{method:"PATCH",headers:{"x-item-version":adjust.updatedAt},body:JSON.stringify({quantity,auditReason:reason})});
                  setCorrections(rows => [{before: adjust, after, reason, checked}, ...rows.filter(r => r.before.id !== item.id)]);
                  updateConfirmed(new Set([...validConfirmed,item.id])); setAdjust(null); onToast("库存已更新，差异已记入活动记录");
                } catch (error) { onToast(error instanceof Error ? error.message : "调整失败"); }
                finally { await onRefresh(); setWorking(false); }
              }}>
                <label>实盘数量（{adjust.unit}）<input className="input mt-1" type="number" min="0" max="999999" step={isCountUnit(adjust.unit) ? 1 : "any"} value={actual} required onChange={e=>setActual(e.target.value)}/></label>
                <label>调整原因<select className="input mt-1" value={reason} onChange={e=>setReason(e.target.value)}>{["盘点纠正","过期丢弃","破损","赠送","漏记入库"].map(value=><option key={value}>{value}</option>)}</select></label>
                <span>账面 {adjust.quantity} · 差异 {actual ? Number((Number(actual)-adjust.quantity).toFixed(6)) : "—"} {adjust.unit}</span>
                <div className="flex justify-end gap-2"><button type="button" className="btn-ghost" disabled={working} onClick={()=>setAdjust(null)}>取消</button><button className="btn-primary" disabled={working || !actual || Number(actual)===adjust.quantity}>复核差异</button></div>
              </form>}
            </div>}
            </div>
          );
        }) : <Empty icon={ClipboardCheck} title="这个空间没有可盘点的物品" text="换一个空间,或先录入物品后再来核对。" />}
        {visibleScopedItems.length < scopedItems.length && <div className="flex justify-center border-t pt-3" style={{ borderColor: "var(--hairline)" }}><button type="button" className="btn-ghost min-h-11 px-5 text-sm" onClick={() => setAuditPage((current) => current + 1)}>还有 {scopedItems.length - visibleScopedItems.length} 件物品,加载更多</button></div>}
      </Panel>

      {unconfirmed.length > 0 && (
        <Panel title="未确认物品" description="盘点结束前,你可以保留它们待下次核对,或统一处理。">
          <Toolbar>
            <button onClick={() => void handleUnconfirmed("empty")} disabled={working} className="btn-ghost min-h-11 text-amber-700">标记为耗尽</button>
            <button onClick={() => void handleUnconfirmed("lost")} disabled={working} className="btn-ghost min-h-11 text-red-500">移入回收站</button>
          </Toolbar>
        </Panel>
      )}
    </Screen>
  );
}
