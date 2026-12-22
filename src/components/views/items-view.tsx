"use client";

import { motion } from "motion/react";
import { LayoutGrid, Images, Table2, CalendarRange, ArrowDown, ArrowUp, BellOff, BellRing, Check, CheckSquare, ChevronDown, Copy, Download, ImagePlus, Minus, MoreHorizontal, Package, Pencil, Pill, Printer, QrCode, Search, ShoppingBasket, Sparkles, Trash2, X } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";
import { categoryIconMap } from "@/components/shared";
import type { Item, Location, ShoppingItem } from "@/types";
import { stockLots } from "@/lib/stock-lots";
import { RemainingControl, type SaveRemaining } from "@/components/remaining-control";
import { needsColdStorage, type StockFilter } from "@/lib/item-visibility";
import { BatchEditModal } from "@/components/batch-edit-modal";
import { isLiquidConsumable } from "@/lib/item-metrics";
import { itemAiHighlights } from "@/lib/item-ai";
import { aiConclusionStale } from "@/lib/item-staleness";
import { ContextMenu, useContextMenu, ContextMenuItem } from "@/components/context-menu";
import { isMedicineCategory, medicineCategoryLabel } from "@/lib/categories";
import { Field } from "@/components/ui-kit";
import { isSortMode, SORT_MODES, sortHint, sortItems, type SortMode } from "@/lib/item-sort";
import { useConfirm } from "@/components/confirm-dialog";
import { Chip, Empty, ListRow, Panel, Screen, Toolbar } from "@/components/ui-kit";
import { ReadOnlyContext, ItemQuickFilter, expiryDateLabel, request, ExpiryWindowContext } from "../shared";
import { Modal } from "./modals";
import { localDateString, localDateOf } from "@/lib/local-date";
import { isLowStock, isRestockPaused } from "@/lib/low-stock";
import { boughtFavoritePurchases } from "@/lib/shopping-list";
import { expiryStatusFor } from "@/lib/expiry-status";

const TYPE_FILTERS = [["ALL", "全部"], ["DURABLE", "耐用品"], ["CONSUMABLE", "消耗品"], ["MEDICINE", "医药"]] as const;

/** 卡片/采购行共用的小徽标:靠字重和淡色面表达状态,不额外画重边框。 */
function TagBadge({ tone, children }: { tone: "warning" | "danger" | "muted"; children: React.ReactNode }) {
  // 文字用 -strong 那一档:原色压在 14~16% 的混色底上只有 4.4:1,axe 实测不达 AA。
  const palette = tone === "danger"
    ? { background: "color-mix(in srgb, var(--danger) 14%, var(--surface-solid))", color: "var(--danger-strong)" }
    : tone === "warning"
      ? { background: "color-mix(in srgb, var(--warning) 16%, var(--surface-solid))", color: "var(--warning-strong)" }
      : { background: "var(--surface-soft)", color: "var(--muted)" };
  return <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-bold" style={palette}>{children}</span>;
}

// 一屏大约能看到 12-20 张卡片,60 是个「首屏够用、滚动不空窗」的量。
const PAGE_SIZE = 60;

export function ItemsView({
  stockFilter, setStockFilter, resetScope, paths, results, searchMatches, returnItemId, onReturned,
  onRefresh, locationFilter, onChangeLocationFilter, allItems, usedUpItems, itemsIgnoringCategory, locations, items, shopping, search, setSearch, filter, setFilter, categoryFilter, setCategoryFilter, onEdit, onOpenDetail, onImageUpload, onDuplicate, onConsume, onRemainingChange, onPauseRestock, onDelete, onQr, onAi, onPrint, onToast, onCopy, onToggleShopping, onFavoriteShopping, onAddShopping, onDeleteShopping, onBatchAi, onToastWithUndo, onCreate }: {
  stockFilter: StockFilter;
  setStockFilter: (next: StockFilter) => void;
  resetScope: (next?: StockFilter) => void;
  paths: ReadonlyMap<string, string>;
  results: Item[];
  searchMatches: Item[];
  returnItemId: string | null;
  onReturned: (id: null) => void;
  onRefresh: () => Promise<unknown>; allItems: Item[]; usedUpItems: Item[]; itemsIgnoringCategory: Item[]; locations: Location[]; items: Item[]; shopping: ShoppingItem[]; search: string; setSearch: (s: string) => void; filter: ItemQuickFilter; setFilter: (f: ItemQuickFilter) => void; categoryFilter: string; setCategoryFilter: (f: string) => void; onEdit: (i: Item) => void; onOpenDetail: (i: Item) => void; onImageUpload: (i: Item, file?: File) => void; onDuplicate: (i: Item) => void; onConsume: (i: Item) => void; onRemainingChange: SaveRemaining;
  onPauseRestock?: (item: Item, days: number | null) => void | Promise<unknown>; onDelete: (i: Item) => void; onQr: (i: Item) => void; onAi: (i: Item) => void; onPrint: (items: Item[]) => void; onToast: (message: string) => void; onCopy: (i: Item) => void; onToggleShopping: (item: ShoppingItem) => void; onFavoriteShopping: (item: ShoppingItem) => void; onAddShopping: () => void; onDeleteShopping: (id: string) => void; onBatchAi: () => void; onToastWithUndo: (message: string, undo: () => Promise<void>) => void; onCreate: (name?: string) => void; locationFilter?: string; onChangeLocationFilter?: (id: string) => void }) {
  const askConfirm = useConfirm();
  const readOnly = useContext(ReadOnlyContext);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 勾选只在「选择模式」下出现:平时每张卡片少一个控件,界面更安静。
  const [selectMode, setSelectMode] = useState(false);
  const [bulkLocationOpen, setBulkLocationOpen] = useState(false);
  const [bulkLocationId, setBulkLocationId] = useState("");
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const selectedItems = allItems.filter((item) => selected.has(item.id));
  const preview = selectedItems.slice(0, 4).map(i => i.name + " × " + i.quantity + i.unit).join("、") + (selectedItems.length > 4 ? " 等" : "");
  const unavailable = !selected.size || selected.size > 100 || selectedItems.length !== selected.size;
  const toggle = (id: string) => setSelected((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const [view, setView] = useState<InventoryView>(() => {
    if (typeof window === "undefined") return "cards";
    try {
      const saved = localStorage.getItem("guiwu.inventory.view");
      return views.find(v => v.id === saved)?.id ?? "cards";
    } catch { return "cards"; }
  });
  const table = view === "table";
  const calendar = view === "calendar";
  const selectView = (next: InventoryView) => {
    setView(next);
    try { localStorage.setItem("guiwu.inventory.view", next); } catch { /* 会话内仍可切换 */ }
  };
  const selectVisible = () => setSelected(new Set(shownItems.map((item) => item.id)));

  // 列表分批渲染:一次只挂载 PAGE_SIZE 张卡片,滚到底部自动追加(也有「加载更多」兜底按钮)。
  // 500 件时此前会一次性渲染 537 张卡片,现在首屏只挂载 60 张。
  // 翻页进度按「查询条件」重置:数据每 15 秒刷新一次不应该把用户已经展开的列表收回去,
  // 所以这里用渲染期比较 key 的写法(React 官方推荐的 adjust-state-during-render),
  // 而不是在 effect 里同步 setState(那会触发级联渲染,React 19 的 lint 也会报错)。
  // 排序偏好存在本地:下次进来还是按上次的方式排。
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    if (typeof window === "undefined") return "updated";
    const saved = localStorage.getItem("home-inventory-item-sort");
    return isSortMode(saved) ? saved : "updated";
  });
  const changeSort = (mode: SortMode) => {
    setSortMode(mode);
    try { localStorage.setItem("home-inventory-item-sort", mode); } catch { /* 隐私模式忽略 */ }
  };
  const coldOnly = stockFilter === "cold";
  const usedUpOnly = stockFilter === "usedUp";
  const queryKey = JSON.stringify([search, filter, categoryFilter, sortMode, locationFilter ?? "ALL", stockFilter]);
  const shownItems = sortItems(results, calendar ? "expiry" : sortMode);
  const returnIndex = returnItemId ? shownItems.findIndex((item) => item.id === returnItemId) : -1;
  const startCount = Math.max(PAGE_SIZE, Math.ceil((returnIndex + 1) / PAGE_SIZE) * PAGE_SIZE);
  const [page, setPage] = useState({ key: queryKey, count: startCount });
  const hasScope = filter !== "ALL" || categoryFilter !== "ALL" || Boolean(locationFilter && locationFilter !== "ALL") || stockFilter !== "live";
  const hasActiveFilters = Boolean(search.trim()) || hasScope;
  const clearFilters = () => {
    setSearch("");
    resetScope();
  };
  if (page.key !== queryKey || page.count < startCount) setPage({ key: queryKey, count: startCount });
  useEffect(() => {
    if (!returnItemId) return;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-result-id="${CSS.escape(returnItemId)}"] button`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center", behavior: "instant" });
      onReturned(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [returnItemId, onReturned]);
  const lots = stockLots(shownItems);
  const visibleCount = Math.min(page.count, Math.max(shownItems.length, PAGE_SIZE));
  const visibleItems = shownItems.slice(0, visibleCount);
  const loadMoreRef = useRef<HTMLButtonElement | null>(null);
  const loadMore = () => setPage((current) => ({ ...current, count: current.count + PAGE_SIZE }));
  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || visibleCount >= shownItems.length) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore();
    }, { rootMargin: "600px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [visibleCount, shownItems.length]);
  const bulk = async (body: Record<string, unknown>, successMessage = "批量更新完成") => { try { await request("/api/items/bulk", { method: "PATCH", body: JSON.stringify({ ...body, ids: [...selected] }) }); setSelected(new Set()); setBulkLocationOpen(false); setBulkEditOpen(false); onToast(successMessage); await onRefresh(); } catch (error) { onToast(error instanceof Error ? error.message : "批量更新失败"); } };
  const bulkDelete = async () => { if (!(await askConfirm(`确定将选中的 ${selected.size} 件物品移入回收站吗?包括「${preview}」。可在回收站恢复。`, { title: "移入回收站", confirmLabel: "移入回收站" }))) return; try { await request("/api/items/bulk", { method: "DELETE", body: JSON.stringify({ ids: [...selected] }) }); const ids = [...selected]; setSelected(new Set()); void onRefresh(); onToastWithUndo(ids.length + " 件已移入回收站", async () => { await request("/api/items/bulk", { method: "PATCH", body: JSON.stringify({ ids, restore: true }) }); }); } catch (error) { onToast(error instanceof Error ? error.message : "批量删除失败"); } };
  const pendingShopping = shopping.filter((item) => item.status === "PENDING");
  // ★ 常买:提示语说「已加入常买清单」,这一栏就得真的存在。采购项一标成「已购买」就离开上面那份
  // 待购列表(实测 3 项 → 2 项),常买标记从此看不到也点不到 —— 买过的常买项留在这里,点勾就回待购。
  const boughtFavorites = boughtFavoritePurchases(shopping);
  const presentCategories = Array.from(new Set(itemsIgnoringCategory.map((item) => item.category).filter(Boolean)));
  const medicineCategories = presentCategories.filter(isMedicineCategory);
  const categoryOptions = filter === "MEDICINE"
    ? ["MEDICINE", ...medicineCategories]
    : ["ALL", ...presentCategories.filter((category) => !isMedicineCategory(category)), ...(medicineCategories.length ? ["MEDICINE"] : [])];
  // 导出「当前筛选结果」为 CSV。纯前端生成:数据本来就在内存里,不必再多一个接口。
  // 带 UTF-8 BOM,否则 Excel 打开中文会乱码。
  const exportCsv = () => {
    // 导出写「厨房/吊柜」这样的完整路径,导入时才能还原层级。
    const header = ["名称", "数量", "单位", "分类", "类型", "存放位置", "剩余量(%)", "购入日期", "到期日期", "单价", "物品编号", "条码", "批号", "开封日", "开封后天数", "序列号", "保修截止", "借出给", "计划归还", "备注"];
    const escape = (value: unknown) => {
      const text = value === null || value === undefined ? "" : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const rows = shownItems.map((item) => [
      item.name, item.quantity, item.unit, item.category, item.type === "CONSUMABLE" ? "消耗品" : "耐用品",
      paths.get(item.locationId ?? "") ?? "", item.remainingPercent, localDateOf(item.purchaseDate), localDateOf(item.expiryDate),
      item.price ?? "", item.itemCode ?? "", item.barcode ?? "", item.lotNumber ?? "", item.openedOn ?? "", item.openDays ?? "", item.serialNumber ?? "", item.warrantyUntil ?? "", item.loanedTo ?? "", item.returnOn ?? "", item.notes ?? "",
    ]);
    const csv = [header, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `归物-物品清单-${localDateString()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    onToast(`已导出 ${shownItems.length} 件物品`);
  };

  const exitSelectMode = () => { setSelected(new Set()); setSelectMode(false); };
  // 类型筛选:桌面在工具行,移动端并入分类轨道,让「搜索 / 类型 / 分类」只占两行。
  const typeChips = TYPE_FILTERS.map(([id, label]) => <Chip key={id} active={filter === id} onClick={() => setFilter(id)}>{label}</Chip>);
  // 一键筛出该放冰箱的物品;数量来自后台规则引擎写入的 storage。
  const coldCount = items.filter(needsColdStorage).length;
  // 已用完(0 件)的物品也要有入口:它们不在物品页、搜索、回收站里,于是空间删不掉、补货也无从下手。
  const usedUpChip = (usedUpItems.length > 0 || usedUpOnly) ? <Chip active={usedUpOnly} onClick={() => setStockFilter(usedUpOnly ? "live" : "usedUp")} ariaLabel={`已用完 ${usedUpItems.length} 件,只看已用完的物品`}>已用完 {usedUpItems.length}</Chip> : null;
  const coldChip = (coldCount > 0 || coldOnly) ? <Chip active={coldOnly} onClick={() => setStockFilter(coldOnly ? "live" : "cold")} ariaLabel={`需冷藏 ${coldCount},只看需冷藏的物品`}>需冷藏 {coldCount}</Chip> : null;
  // 快筛也要应用到分类计数。保留已选的零结果分类，方便用户查出是哪一项限制了搜索。
  if (!categoryOptions.includes(categoryFilter)) categoryOptions.push(categoryFilter);
  const basis = coldOnly ? itemsIgnoringCategory.filter(needsColdStorage) : itemsIgnoringCategory;
  const categoryButtons = categoryOptions.map((category) => {
    const count = category === "ALL" ? basis.length : category === "MEDICINE" ? basis.filter((item) => isMedicineCategory(item.category)).length : basis.filter((item) => item.category === category).length;
    return <button key={category} type="button" className="browse-rail-item" aria-pressed={categoryFilter === category} data-active={categoryFilter === category} onClick={() => setCategoryFilter(category)}><span>{category === "ALL" ? "全部分类" : category === "MEDICINE" ? "医药(按用途)" : isMedicineCategory(category) ? medicineCategoryLabel(category) : category}</span><span className="browse-rail-count">{count}</span></button>;
  });
  return <>
    <Screen
      className="stock-room" title="物品与采购"
      description="知道家里有什么,也记得还要买什么。"
      actions={<><ViewPicker view={view} select={selectView} />{!readOnly && <button onClick={onBatchAi} className="btn-ghost flex items-center gap-1.5 text-xs" aria-label="AI 批量识别物品" title="上传多张照片或小票,AI 生成草稿后批量入库"><Sparkles size={15} /><span className="desktop-only">批量识别</span></button>}{!readOnly && <button onClick={onAddShopping} className="btn-ghost flex items-center gap-1.5 text-xs" aria-label="添加采购项"><ShoppingBasket size={15} /><span className="desktop-only">添加采购项</span></button>}</>}
    >
      <Toolbar className="inventory-toolbar">
        <label className="flex min-w-24 max-w-full items-center gap-1 text-xs font-bold muted max-md:flex-1">
  <span className="sr-only">空间</span>
  <select
    aria-label="按空间筛选物品"
    value={locationFilter ?? "ALL"}
    onChange={(event) => onChangeLocationFilter?.(event.target.value)}
    className="input min-w-0 max-w-32 truncate py-1.5 text-xs md:max-w-44"
  >
    <option value="ALL">全部空间</option>
    {locations.map((location) => <option key={location.id} value={location.id}>{paths.get(location.id) ?? location.name}</option>)}
  </select>
</label>
<label className="flex shrink-0 items-center gap-1 text-xs font-bold muted">
          <span className="max-md:sr-only">排序</span>
          <select
            aria-label="物品排序方式"
            disabled={calendar} value={calendar ? "expiry" : sortMode}
            onChange={(event) => changeSort(event.target.value as SortMode)}
            className="input w-auto py-1.5 text-xs"
          >
            {SORT_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
          </select>
        </label>
        <div className="hidden min-w-0 items-center gap-2 md:flex">{typeChips}{coldChip}{usedUpChip}</div>
        <span className="hidden shrink-0 text-xs tabular-nums muted md:inline">{shownItems.length} 件</span>
        {hasActiveFilters && <button type="button" onClick={clearFilters} className={`btn-ghost flex min-h-10 shrink-0 items-center gap-1 px-2.5 py-1.5 text-xs font-bold max-md:order-last ${hasScope ? "" : "max-md:hidden"}`} aria-label="清除全部物品筛选"><span aria-hidden="true">清除筛选</span><X size={14} /></button>}
{locationFilter && locationFilter !== "ALL" && (
  <button
    type="button"
    onClick={() => onChangeLocationFilter?.("ALL")}
    className="flex min-h-11 min-w-0 max-w-full items-center gap-1 rounded-full max-md:order-last px-2.5 py-1 text-xs font-bold"
    style={{ background: "var(--primary-soft)", color: "var(--primary)" }}
    aria-label={`空间:${paths.get(locationFilter) ?? "未知"}，清除空间筛选`}
  >
    <span className="truncate">空间:{paths.get(locationFilter) ?? "未知"}</span>
    <X size={12} />
  </button>
)}
        {(calendar || sortMode === "expiry") && (() => {
          const hint = sortHint("expiry", shownItems);
          return hint ? <span className="hidden shrink-0 text-xs muted lg:inline">{hint}</span> : null;
        })()}
        <button onClick={exportCsv} disabled={shownItems.length === 0} className="btn-ghost flex shrink-0 items-center gap-1.5 px-2.5 py-1.5 text-xs disabled:opacity-40" aria-label="导出当前筛选为 CSV" title="把当前筛选出的物品导出成 CSV(Excel 可直接打开)"><Download size={15} /><span className="desktop-only">导出</span></button>
        <div className="flex shrink-0 items-center gap-2 md:ml-auto">
          {readOnly
            ? null
            : selectMode
            ? <button onClick={exitSelectMode} className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs">完成</button>
            : <button onClick={() => setSelectMode(true)} disabled={shownItems.length === 0} className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-40"><CheckSquare size={15} /><span className="max-[374px]:sr-only">选择</span></button>}
        </div>
      </Toolbar>

      <nav className="inventory-sections" aria-label="库存与采购导航">
        <a href="#inventory-items" className="inventory-section-tab" aria-current="page"><Package size={16} /><span>家中物品</span><strong aria-live="polite" aria-atomic="true" aria-label={`匹配物品 ${shownItems.length} 件`}>{shownItems.length}</strong></a>
        <a href="#shopping-list" className="inventory-section-tab"><ShoppingBasket size={16} /><span>待采购</span><strong>{pendingShopping.length}</strong></a>
      </nav>

      {selectMode && <Toolbar className="mt-2 flex-nowrap overflow-x-auto">
        <span className="shrink-0 text-xs font-black" style={{ color: "var(--primary)" }}>已选 {selected.size} 件{selected.size > 100 ? " · 修改请分批，每次最多 100 件" : selectedItems.length !== selected.size ? " · 记录有变，请重新选择" : ""}</span>
        <span className="h-5 w-px shrink-0" style={{ background: "var(--border)" }} />
        <button onClick={selectVisible} className="btn-ghost shrink-0 px-3 py-1.5 text-xs">选中全部 {shownItems.length} 条筛选结果</button>
        <button disabled={unavailable} onClick={() => { setBulkLocationId(selectedItems[0]?.locationId ?? ""); setBulkLocationOpen(true); }} className="btn-ghost shrink-0 px-3 py-1.5 text-xs">批量移动位置</button>
        <button disabled={unavailable} onClick={() => setBulkEditOpen(true)} className="btn-ghost shrink-0 px-3 py-1.5 text-xs">批量编辑</button>
        <button disabled={!selectedItems.length} onClick={() => onPrint(selectedItems)} className="btn-primary flex shrink-0 items-center gap-1.5 px-3 py-1.5 text-xs"><Printer size={15} />打印二维码</button>
        <button disabled={unavailable} onClick={bulkDelete} className="btn-ghost shrink-0 px-3 py-1.5 text-xs text-red-500">移入回收站</button>
      </Toolbar>}

      {lots.length > 0 && <details className="surface p-4 text-sm">
        <summary className="cursor-pointer font-bold">分批库存 · {lots.length} 组同名消耗品</summary>
        <p className="my-2 muted">按当前筛选汇总，优先显示最早到期的记录。请核对规格和日期。</p>
        {lots.map(({first, rows, quantity}) => <section key={first.id} className="border-t border-[var(--border)] py-3">
          <h3 className="font-bold">{first.name} · {quantity} {first.unit} · {rows.length} 批</h3>
          {rows.map(row => <div className="flex flex-wrap items-center justify-between gap-2" key={row.id}>
            <button className="min-h-11 text-left" onClick={() => onOpenDetail(row)}>{row.location?.name || "未设置位置"} · {row.quantity} {row.unit} · {row.expiryDate ? localDateOf(row.expiryDate) + " 到期" : "未设有效期"} {row.price != null && " · ¥" + row.price.toFixed(2)}</button>
            {!readOnly && row === first && row.quantity >= 1 && !isLiquidConsumable(row) && (!row.expiryDate || localDateOf(row.expiryDate) >= localDateString()) && <button className="btn-ghost min-h-11" onClick={() => onConsume(row)}>用掉 1 {row.unit}</button>}
          </div>)}
        </section>)}
      </details>}
      <div id="inventory-items" className="browse-layout scroll-mt-4">
        <nav className="browse-rail" aria-label="物品分类">
          <div className="flex shrink-0 flex-wrap items-center gap-2 md:hidden">{typeChips}{coldChip}{usedUpChip}</div>
          <span className="h-5 w-px shrink-0 md:hidden" style={{ background: "var(--border)" }} />
          {categoryButtons}
        </nav>
        <div className="min-w-0">
          {shownItems.length
            ? <div className={view !== "cards" ? "grid min-w-0 grid-cols-1 gap-3" : "stock-grid grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"}>
              {table && <div className="surface ledger overflow-auto" role="region" aria-label="库存明细，可横向滚动" tabIndex={0}><table className="stock-table w-full text-left text-sm">
                <thead><tr>{columns.map(({ label, mode }) => <th key={label} scope="col" aria-sort={mode && sortMode === mode ? mode === "quantity" ? "descending" : "ascending" : undefined}>
                  {mode ? <button type="button" onClick={() => changeSort(mode)}>{label}{mode === "quantity" ? <ArrowDown size={13}/> : <ArrowUp size={13}/>}</button> : label}
                </th>)}</tr></thead>
                <tbody>{visibleItems.map(row => <tr key={row.id} data-result-id={row.id}>
                  <td>{selectMode && <input className="mr-2" type="checkbox" aria-label={"选择" + row.name} checked={selected.has(row.id)} onChange={() => toggle(row.id)}/>}
                    <button className="min-h-11 font-bold hover:underline" onClick={() => onOpenDetail(row)}>{row.name}</button></td>
                  <td>{row.location?.name || "未设置"}</td><td>{row.quantity} {row.unit}</td>
                  <td><DateMark item={row} /></td><td>{row.price == null ? "—" : "¥" + row.price.toFixed(2)}</td>
                  <td><button className="btn-ghost" onClick={() => readOnly ? onOpenDetail(row) : onEdit(row)}>{readOnly ? "查看" : "编辑"}</button></td>
                </tr>)}</tbody></table></div>}
              {(calendar || view === "gallery") && <div className={calendar ? "date-track" : "inventory-gallery"}>
                {visibleItems.map((item, i) => {
                  const month = localDateOf(item.expiryDate)?.slice(0, 7);
                  const first = !i || month !== localDateOf(visibleItems[i - 1].expiryDate)?.slice(0, 7);
                  return <div className="min-w-0" key={item.id} data-result-id={item.id}>
                    {calendar && first && <h3>{month ? month.replace("-", " 年 ") + " 月" : "未设置到期日"}</h3>}
                    <CatalogEntry item={item} calendar={calendar} selecting={selectMode} selected={selected.has(item.id)}
                      onOpen={() => selectMode ? toggle(item.id) : onOpenDetail(item)} />
                  </div>;
                })}
              </div>}
              {view === "cards" && visibleItems.map((item, index) => <motion.div className="h-full min-w-0" data-result-id={item.id} key={item.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(index * 0.05, 0.2) }}><ItemCard item={item} selected={selected.has(item.id)} showSelect={selectMode} onSelect={() => toggle(item.id)} onEdit={() => onEdit(item)} onOpenDetail={() => onOpenDetail(item)} onImageUpload={(file) => onImageUpload(item, file)} onDuplicate={() => void onDuplicate(item)} onConsume={() => onConsume(item)} onRemainingChange={onRemainingChange} onPauseRestock={onPauseRestock} onDelete={() => onDelete(item)} onQr={() => onQr(item)} onAi={() => onAi(item)} onCopy={() => onCopy(item)} /></motion.div>)}
              {visibleItems.length < shownItems.length && (
                <div className="col-span-full flex justify-center py-4">
                  <button ref={(node) => { loadMoreRef.current = node; }} type="button" onClick={loadMore} className="btn-ghost min-h-11 px-4 text-xs">
                    还有 {shownItems.length - visibleItems.length} 件,加载更多
                  </button>
                </div>
              )}
            </div>
            : <Panel>
                {allItems.length === 0 && !search.trim()
                  ? <Empty icon={Package} title="还没有录入物品" text="先填名称和数量，其他信息可以之后再补。" action={!readOnly && <button onClick={() => onCreate()} className="btn-primary min-h-11 px-4 text-sm">录入第一件物品</button>} />
                  : <InventoryEmpty
                      search={search.trim()} matches={searchMatches} liveCount={items.length} usedUpCount={usedUpItems.length}
                      stockFilter={stockFilter} changeStock={setStockFilter} resetScope={resetScope}
                      onClear={hasActiveFilters ? clearFilters : undefined} onCreate={readOnly ? undefined : onCreate}
                    />}
              </Panel>}
        </div>
      </div>

      <details id="shopping-list" className="surface group mt-6 min-w-0 scroll-mt-4 rounded-[20px] p-4 sm:p-5">
        <summary className="flex cursor-pointer list-none items-center gap-3 [&::-webkit-details-marker]:hidden">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}><ShoppingBasket size={20} /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-black">采购清单</span><span className="mt-1 block truncate text-xs muted">{pendingShopping.length ? `${pendingShopping.length} 项等你顺路带回家` : "暂时没有需要采购的东西"}</span></span>
          <ChevronDown size={17} className="shrink-0 muted transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-4 border-t pt-1" style={{ borderColor: "var(--hairline)" }}>
          {pendingShopping.length
            ? pendingShopping.map((item) => <ShoppingRow key={item.id} item={item} onToggle={() => onToggleShopping(item)} onFavorite={() => onFavoriteShopping(item)} onDelete={() => onDeleteShopping(item.id)} />)
            : <Empty icon={ShoppingBasket} title="暂时没有需要采购的东西" text="需要添置时,用页面右上角的「添加采购项」记一笔。" />}
          {boughtFavorites.length > 0 && <div className="mt-3 border-t pt-1" style={{ borderColor: "var(--hairline)" }}>
            <p className="mb-1 mt-2 text-xs muted">常买 · 买过的留在这里,点一下右边的勾就能改回待采购。</p>
            {boughtFavorites.map((item) => <ShoppingRow key={item.id} item={item} onToggle={() => onToggleShopping(item)} onFavorite={() => onFavoriteShopping(item)} onDelete={() => onDeleteShopping(item.id)} />)}
          </div>}
        </div>
      </details>
    </Screen>
    {bulkLocationOpen && <Modal title="批量移动位置" subtitle={`已选 ${selected.size} 件物品,包括 ${preview}。`} onClose={() => setBulkLocationOpen(false)}><div className="space-y-4"><Field label="新的存放位置"><select autoFocus className="input" value={bulkLocationId} onChange={(e) => setBulkLocationId(e.target.value)}>{[{ id: "", name: "未设置 / 清空位置" }, ...locations.map(l => ({id:l.id, name:paths.get(l.id) ?? l.name}))].map((location) => <option key={location.id || "empty"} value={location.id}>{location.name}</option>)}</select></Field><p className="m-0 text-xs muted">确认后会更新全部已选物品的存放位置。</p><div className="flex gap-3 pt-2"><button type="button" onClick={() => setBulkLocationOpen(false)} className="btn-ghost flex-1">取消</button><button type="button" onClick={() => void bulk({ locationId: bulkLocationId || null }, "批量移动位置已完成")} className="btn-primary flex-1">确认移动</button></div></div></Modal>}
    {bulkEditOpen && <BatchEditModal selectedCount={selected.size} preview={preview} initialLocationId={selectedItems[0]?.locationId ?? ""} locations={locations} onClose={() => setBulkEditOpen(false)} onApply={(updates) => { void bulk(updates, "批量编辑已完成"); }} />}
  </>;
}

function InventoryEmpty({ search, matches, liveCount, usedUpCount, stockFilter, changeStock, resetScope, onClear, onCreate }: {
  search: string;
  matches: Item[];
  liveCount: number;
  usedUpCount: number;
  stockFilter: StockFilter;
  changeStock: (filter: StockFilter) => void;
  resetScope: (filter: StockFilter) => void;
  onClear?: () => void;
  onCreate?: (name: string) => void;
}) {
  const live = matches.filter((item) => item.quantity > 0).length;
  const canAdd = !matches.length && onCreate && search && search.length <= 80;
  const alternate = stockFilter !== "live" && liveCount
    ? { label: `查看在用物品（${liveCount}）`, run: () => changeStock("live") }
    : stockFilter !== "usedUp" && usedUpCount
      ? { label: `查看已用完（${usedUpCount}）`, run: () => changeStock("usedUp") }
      : matches.length
        ? { label: live ? `查看全屋在用物品（${live}）` : `查看全屋已用完（${matches.length}）`, run: () => resetScope(live ? "live" : "usedUp") }
        : null;
  return <Empty icon={Search}
    title={search ? "没有找到物品" : stockFilter === "cold" ? "没有需要冷藏的物品" : "没有符合条件的物品"}
    text={alternate ? (search ? "其他范围里有匹配项，可以保留关键词继续查找。" : "可以切换库存范围，或清除筛选。") : "换个关键词或筛选条件试试"}
    action={<div className="flex flex-wrap justify-center gap-2">
      {alternate && <button onClick={alternate.run} className="btn-primary min-h-11 px-4 text-sm">{alternate.label}</button>}
      {canAdd && <button onClick={() => onCreate(search)} className="btn-primary min-h-11 max-w-full px-4 text-sm [overflow-wrap:anywhere]">录入「{search}」</button>}
      {onClear && <button onClick={onClear} className="btn-ghost min-h-11 px-4 text-sm">清除筛选</button>}
    </div>}
  />;
}

export function ItemCard({ item, onEdit, onOpenDetail, onImageUpload, onDuplicate, onConsume, onRemainingChange, onPauseRestock, onDelete, onQr, onAi, onCopy, onSelect, selected = false, showSelect = false, compact = false }: { item: Item; onEdit: () => void; onOpenDetail?: () => void; onImageUpload?: (file: File) => void; onDuplicate?: () => void; onConsume: () => void; onRemainingChange?: SaveRemaining;
  onPauseRestock?: (item: Item, days: number | null) => void | Promise<unknown>; onDelete?: () => void; onQr: () => void; onAi: () => void; onCopy?: () => void; onSelect?: () => void; selected?: boolean; showSelect?: boolean; compact?: boolean }) {
  const low = isLowStock(item);
  const CategoryIcon = isMedicineCategory(item.category) ? Pill : (categoryIconMap[item.category] || Package);
  const readOnly = useContext(ReadOnlyContext);
  const ai = itemAiHighlights(item);
  // 物品改过、但结论还是旧的:列表上给个明确提示,免得用户以为 AI 已经看过最新信息。
  const aiStale = ai.hasHighlights && aiConclusionStale({ updatedAt: item.updatedAt, aiAnalyzedAt: item.aiAnalyzedAt });
  const isMedicine = isMedicineCategory(item.category);
  const showRemaining = !compact && item.quantity > 0 && isLiquidConsumable(item) && onRemainingChange;
  // 「用掉一个」只对按个数消耗的消耗品有意义:液体交给卡片底部的余量控件。
  // 库存 0 就不要这颗按钮:app-provider 里对 0 库存是静默 return(点了毫无反应),
  // 而「已用完」列表里全是 0 库存的物品 —— 实测每件都挂着「用掉 1 X」,点了什么都不发生。
  const canConsumeOne = !compact && !readOnly && item.type === "CONSUMABLE" && !isLiquidConsumable(item) && item.quantity > 0 && Boolean(onConsume);
  // 临期窗口跟用户设置走:此前这里硬编码 30 天,和提醒中心的「提前 N 天」是两套标准
  const expiryWindowDays = useContext(ExpiryWindowContext);
  const expiryStatus = expiryStatusFor(item.expiryDate, undefined, expiryWindowDays);
  const expired = expiryStatus?.expired ?? false;
  const expiring = expiryStatus?.expiring ?? false;
  const context = useContextMenu();
  const contextItems: ContextMenuItem[] = [{ label: "编辑物品", icon: Pencil, onClick: onEdit, disabled: readOnly }, ...(onDuplicate ? [{ label: "复制为新物品", icon: Copy, onClick: onDuplicate, disabled: readOnly }] : []), ...(onCopy ? [{ label: "复制物品编号", icon: Copy, onClick: onCopy }] : []), { label: "显示二维码", icon: QrCode, onClick: onQr }, { label: isMedicine ? "AI 补全药品说明" : "AI 识别与建议", icon: Sparkles, onClick: onAi }];
  // 「暂停补货提醒」此前只有字段与逻辑、界面没有入口:用户根本开不了这个功能。
  if (!readOnly && item.type === "CONSUMABLE" && onPauseRestock) {
    const paused = isRestockPaused(item);
    contextItems.push(paused
      ? { label: "恢复补货提醒", icon: BellRing, onClick: () => onPauseRestock(item, null) }
      : { label: "暂停补货提醒 7 天", icon: BellOff, onClick: () => onPauseRestock(item, 7) },
    );
  }
  if (onDelete) contextItems.push({ label: "移入回收站", icon: Trash2, onClick: onDelete, disabled: readOnly, danger: true, separatorBefore: true });
  return <><div onContextMenu={context.onContextMenu} className="h-full min-w-0">
    <Panel padded={false} className={`group relative flex h-full min-w-0 flex-col overflow-hidden transition-transform duration-200 active:scale-[.99] ${compact ? "p-3" : "p-3.5"} ${selected ? "shadow-[inset_0_0_0_2px_var(--primary)]" : "hover:-translate-y-0.5"}`}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <label className={`file-label ${compact ? "size-11 text-lg" : "size-12 text-xl"} relative grid shrink-0 place-items-center rounded-2xl bg-cover bg-center`} style={item.imageUrl ? { backgroundImage: `url(${item.imageUrl})` } : { background: "var(--surface-soft)", color: "var(--muted)" }} title="点击上传物品照片">{!item.imageUrl && <CategoryIcon size={compact ? 18 : 20} />}{onImageUpload && <><input type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only" aria-label={`上传「${item.name}」的照片`} onChange={(event) => { const file = event.target.files?.[0]; if (file) onImageUpload(file); event.currentTarget.value = ""; }} /><span className="pointer-events-none absolute inset-0 grid place-items-center rounded-2xl bg-black/35 text-white opacity-0 transition group-hover:opacity-100"><ImagePlus size={16} /></span></>}</label>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 pr-8">
            <button type="button" onClick={onOpenDetail} className="flex min-h-11 min-w-0 flex-1 items-center text-left md:min-h-10"><span className="min-w-0 truncate text-sm font-extrabold hover:underline" title={item.name}>{item.name}</span></button>
            {ai.hasHighlights && <Sparkles size={12} className="shrink-0" style={{ color: "var(--primary)" }} aria-label="有 AI 信息" />}{/* 「建议重新分析」移到下面那行状态标签里 —— 它挤在这里会把物品名压到 50px 左右(实测「可口可乐罐装」被截成「可口...」) */}
            <span className="shrink-0 text-sm font-black tabular-nums">{item.quantity}<span className="ml-0.5 text-xs font-normal muted">{item.unit}</span></span>
          </div>
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 text-xs muted">
            <span className="min-w-0 flex-auto basis-16 truncate">{[item.location?.name || "未设置位置", item.category.replace(/^医药·/, ""), item.type === "CONSUMABLE" ? "消耗品" : "耐用品"].join(" · ")}</span>
            {expired || expiring ? <TagBadge tone={expired ? "danger" : "warning"}>{expiryDateLabel(item)}</TagBadge> : null}
            {low && <TagBadge tone="warning">需补货</TagBadge>}
            {item.storage === "COLD" && <TagBadge tone="muted">需冷藏</TagBadge>}
            {aiStale && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); event.preventDefault(); onAi(); }}
                className="flex min-h-11 shrink-0 items-center rounded-full px-2 text-[10px] font-bold transition-transform active:scale-95 sm:min-h-0 sm:px-1.5 sm:py-0.5"
                style={{ background: "var(--warning-soft)", color: "var(--warning)" }}
                title="物品信息改过,点这里让 AI 重新看一遍"
                aria-label={`建议重新分析「${item.name}」`}
              >
                建议重新分析
              </button>
            )}
            {item.storage === "COLD_AFTER_OPEN" && <TagBadge tone="muted">开封后冷藏</TagBadge>}
          </div>
          {canConsumeOne && <button type="button" onClick={onConsume} className="tap-target mt-2 inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-full px-2 text-xs font-bold transition-colors md:px-2.5" style={{ background: "var(--primary-soft)", color: "var(--primary-strong)" }} title={`消耗 1 ${item.unit}`} aria-label={`用掉 1 ${item.unit}`}><Minus size={13} /><span className="hidden md:inline">用掉 1 {item.unit}</span></button>}
        </div>
      </div>
      {showRemaining && <RemainingControl item={item} onSave={readOnly || showSelect ? undefined : onRemainingChange} />}
      {!readOnly && showSelect && onSelect && <button onClick={onSelect} className={`icon-action absolute left-1 top-1 z-10 backdrop-blur-sm ${selected ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"}`} style={{ background: selected ? "var(--primary)" : "color-mix(in srgb, var(--surface-solid) 88%, transparent)", color: selected ? "var(--on-primary)" : "var(--muted)" }} aria-label={selected ? "取消选择" : "选择物品"} title={selected ? "取消选择" : "选择物品"}>{selected ? <X size={15} /> : <CheckSquare size={15} />}</button>}
      <button type="button" onClick={(event) => context.onContextMenu(event)} className="icon-action absolute right-1 top-1" aria-haspopup="menu" aria-label="更多操作" title="更多操作"><MoreHorizontal size={16} /></button>
    </Panel>
  </div><ContextMenu menu={context.menu} items={contextItems} onClose={context.close} /></>;
}

/**
 * 采购项的一行。
 *
 * `done`(已购买)这一支此前没有任何调用点 —— 物品页只把待采购的行传进来,于是「已购买」的行
 * 谁都看不到,常买标记也就跟着消失。现在「常买」那一栏会把买过的行传进来(见上面的 boughtFavorites)。
 */
export function ShoppingRow({ item, onToggle, onFavorite, onDelete, compact = false }: { item: ShoppingItem; onToggle: () => void; onFavorite?: () => void; onDelete: () => void; compact?: boolean }) {
  const done = item.status === "PURCHASED";
  const context = useContextMenu();
  const contextItems: ContextMenuItem[] = [{ label: done ? "标记为待采购" : "标记为已采购", icon: Check, onClick: onToggle }, { label: "删除采购项", icon: X, onClick: onDelete, danger: true, separatorBefore: true }];
  return <><motion.div layout onContextMenu={context.onContextMenu} className="group min-w-0">
    <ListRow
      icon={done ? Check : ShoppingBasket}
      title={<span className={done ? "line-through opacity-50" : ""}>{item.name}</span>}
      meta={compact ? undefined : `${item.quantity} ${item.unit} · ${item.source === "low-stock" ? "库存提醒" : item.category || "手动添加"}`}
      trailing={<>
        {!compact && item.priority === 2 && !done && <TagBadge tone="danger">优先</TagBadge>}
        <button onClick={onToggle} aria-label={done ? "标记为未购买" : "标记为已购买"} title={done ? "标记为未购买" : "标记为已购买"} aria-pressed={done} className="grid size-11 shrink-0 place-items-center rounded-xl border transition md:size-10" style={done ? { background: "var(--success)", borderColor: "var(--success)", color: "var(--on-primary)" } : { borderColor: "var(--border)", background: "var(--surface-solid)" }}>{done && <Check size={16} />}</button>
        {onFavorite && <button onClick={onFavorite} className="icon-action" aria-label={item.isFavorite ? "取消常买" : "标记为常买"} title={item.isFavorite ? "取消常买" : "标记为常买"} style={item.isFavorite ? { color: "var(--warning)" } : undefined}>★</button>}
        <button onClick={onDelete} aria-label="删除采购项" title="删除采购项" className="grid size-11 shrink-0 place-items-center rounded-xl muted opacity-0 transition focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-100 md:size-10"><X size={16} /></button>
      </>}
    />
  </motion.div><ContextMenu menu={context.menu} items={contextItems} onClose={context.close} /></>;
}

const views = [
  { id: "cards", label: "卡片", icon: LayoutGrid },
  { id: "gallery", label: "照片墙", icon: Images },
  { id: "table", label: "表格", icon: Table2 },
  { id: "calendar", label: "到期轴", icon: CalendarRange },
] as const;
type InventoryView = typeof views[number]["id"];
const columns: { label: string; mode?: SortMode }[] = [
  { label: "物品名称", mode: "name" }, { label: "位置" }, { label: "库存", mode: "quantity" },
  { label: "到期日", mode: "expiry" }, { label: "单价" }, { label: "操作" },
];
function ViewPicker({ view, select }: { view: InventoryView; select: (view: InventoryView) => void }) {
  return <div className="view-picker" role="group" aria-label="物品展示方式">
    {views.map(({ id, label, icon: Icon }) => <button key={id} type="button" title={label} aria-label={label + "视图"} aria-pressed={view === id} onClick={() => select(id)}>
      <Icon size={16} /><span>{label}</span>
    </button>)}
  </div>;
}
function DateMark({ item }: { item: Item }) {
  const windowDays = useContext(ExpiryWindowContext);
  const tone = expiryStatusFor(item.expiryDate, undefined, windowDays)?.tone;
  return <span className="date-mark" data-tone={tone || undefined}>{item.expiryDate ? localDateOf(item.expiryDate) : "—"}{tone && <b>{expiryDateLabel(item)}</b>}</span>;
}
export function CatalogEntry({ item, onOpen, calendar, selecting, selected }: {
  item: Item; onOpen: () => void; calendar?: boolean; selecting?: boolean; selected?: boolean;
}) {
  const Icon = isMedicineCategory(item.category) ? Pill : categoryIconMap[item.category] || Package;
  const [failed, setFailed] = useState("");
  const photo = item.imageUrl && item.imageUrl !== failed;
  return <button type="button" className="catalog-entry" onClick={onOpen} aria-pressed={selecting ? selected : undefined}>
    <span className="catalog-cover" data-family={isMedicineCategory(item.category) ? "医药" : item.category}>
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img loading="lazy" alt="" src={item.imageUrl!} onError={() => setFailed(item.imageUrl!)} />
      ) : <Icon size={42} strokeWidth={1.4} />}
      {!calendar && <span>{item.category}</span>}
    </span>
    <span className="catalog-info"><strong>{item.name}</strong><small>{item.location?.name || "未设置位置"}</small></span>
    <span className="catalog-qty">{item.quantity} {item.unit}</span>
    {(calendar || item.expiryDate) && <DateMark item={item} />}
    {selecting && <span className="catalog-tick">{selected && <Check size={16}/>}</span>}
  </button>;
}
