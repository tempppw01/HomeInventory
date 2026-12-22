"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { Bell, Bot, Info, Monitor, Moon, PanelLeftClose, Plus, RefreshCw, SlidersHorizontal, Sun, Trash2 } from "lucide-react";
import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";

import { LoadingView, PageShell } from "@/components/ui-kit";
import { Brand, assistantPositionStorageKey, mobileNavItems, navItems, type AssistantPosition } from "@/components/shared";
import { clampAssistantPosition, type ViewportMetrics } from "@/lib/assistant-position";
import { useApp } from "@/components/app/app-provider";
import { pathForView } from "@/components/app/routes";
import { APP_VERSION } from "@/lib/version";
import { pendingBannerText } from "@/lib/outbox-core";

import { RecycleBinModal } from "@/components/recycle-bin-modal";
import { AiChat } from "@/components/ai-chat";
import { AiAssistantModal } from "@/components/ai-assistant-modal";
import { PrintStudio } from "@/components/print-studio";
import { SearchBox } from "@/components/search-box";
import { BatchAiImport } from "@/components/batch-ai-import";
import { useModalFocusManagement } from "@/lib/dialog-focus";
import { NotificationsModal, WelcomeModal, QrModal, ShoppingModal, LocationModal } from "@/components/views/modals";
import { DashboardView } from "@/components/views/dashboard-view";
import { ItemsView } from "@/components/views/items-view";
import { LocationsView } from "@/components/views/locations-view";
import { TasksView, TaskModal } from "@/components/views/tasks-view";
import { AuditView } from "@/components/views/audit-view";
import { SettingsView } from "@/components/views/settings-view";
import { AboutView } from "@/components/views/about-view";
import { ItemModal } from "@/components/views/item-modal";
import { SyncCenter } from "../sync-center";
import { OfflineBanner } from "@/components/offline-banner";

/**
 * 应用外壳:桌面侧栏 / 顶栏 / 移动底部导航 / toast / 助手悬浮球 + 全部全局弹窗。
 *
 * 这里不含任何状态,所有数据与动作都来自 useApp();一级导航是 <Link>,
 * 当前项由 usePathname() 推导,因此 data-active / aria-current 仍然准确。
 */
export function AppChrome({ children }: { children?: React.ReactNode }) {
  const app = useApp();
  const [entry, setEntry] = useState<{key: number; initialName?: string; defaults?: Partial<import("../shared").ItemDraft>}>({key: 0});
  const {
    data, loading, setLoading, refresh, loadError, view, openView, beginNavigation, search, setSearch, locationFilter, changeLocationFilter,
    typeFilter, categoryFilter, changeTypeFilter, changeCategoryFilter, filteredItems, usedUpItems, itemsIgnoringCategory, offline, lastSyncedAt, pending, pendingError,
    readOnly, role, aiAvailable, lowStock, pendingShopping, tasks, expiring, expired, totalValue, now,
    theme, cycleTheme, setThemeMode, density, motionMode, setDensity, setMotionMode,
    sidebarCollapsed, toggleSidebar, modal, setModal, editing, editingLocation, setEditingLocation, closeModal,
    qrItem, setQrItem, aiItem, setAiItem, printItems, setPrintItems, chatOpen, setChatOpen, chatSeed, setChatSeed,
    showWelcome, dismissWelcome, toast, toastAction, setToast, setToastAction,
    openEdit, openDetail, uploadItemImage, duplicateItem, copyText, removeShopping, consume,
    updateRemaining, removeItem, mergeItems, pauseRestock, addRestockSuggestion, addItem, addShoppingItem, toggleShopping, toggleFavoriteShopping,
    toggleTask, deleteTask,
  } = app;

  const searchNavigation = useRef(false);
  useEffect(() => { searchNavigation.current = false; }, [view]);
  const changeSearch = (value: string) => {
    setSearch(value);
    if (view !== "items" && value.trim() && !searchNavigation.current) {
      searchNavigation.current = true;
      app.resetItemScope();
      openView("items");
    }
  };

  // 详情页的「问 AI 关于这件」会带着 ?ask= 跳回来:这里接住、预填,再把参数从地址栏清掉。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const question = params.get("ask");
    if (!question) return;
    setChatSeed(question);
    setChatOpen(true);
    params.delete("ask");
    const next = window.location.pathname + (params.toString() ? `?${params.toString()}` : "");
    window.history.replaceState(null, "", next);
  }, [setChatSeed, setChatOpen]);

  // 焦点兜底:任何弹窗关闭后,如果焦点掉到了 body,就还回它打开前的那个元素。
  //
  // 为什么放在这里而不是每个弹窗组件里:弹窗有十来个(共享 Modal 与各自手写的都有),
  // 逐个维护必然漏;而「关闭后焦点掉到 body」这个现象是统一的 ——
  // 键盘用户遇到它就得从页面开头重新 Tab 一遍。
  // 只在「焦点确实丢了」时才动手,避免和组件自己更精确的焦点管理打架。
  useEffect(() => {
    let lastFocused: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // 只记弹窗之外的元素:那才是「打开弹窗之前」用户所在的位置。
      if (target.closest('[role="dialog"]')) return;
      lastFocused = target;
    };
    document.addEventListener("focusin", onFocusIn);
    // 全局观察器会非常频繁地触发,用 rAF 去抖:每帧最多判断一次,避免拖慢渲染。
    let hadDialog = Boolean(document.querySelector('[role="dialog"]'));
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const hasDialog = Boolean(document.querySelector('[role="dialog"]'));
        // 普通列表更新（例如收起搜索建议）也会触发观察器。只在最后一个弹窗关闭时恢复焦点。
        const closed = hadDialog && !hasDialog;
        hadDialog = hasDialog;
        if (!closed) return;
        if (document.activeElement && document.activeElement !== document.body) return;
        if (lastFocused?.isConnected) lastFocused.focus({ preventScroll: true });
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      observer.disconnect();
    };
  }, []);  // Keeps keyboard focus inside whichever modal is open, returns it to the
  // trigger on close, and stops the page behind from scrolling.
  useModalFocusManagement();

  return (
    <div className={`min-h-screen md:grid ${sidebarCollapsed ? "md:grid-cols-[76px_minmax(0,1fr)]" : "md:grid-cols-[232px_minmax(0,1fr)]"}`}>
      <aside className={`app-rail desktop-only sticky top-0 h-screen border-r px-3 py-5 transition-[width] duration-200 ${sidebarCollapsed ? "items-center" : ""}`} style={{ borderColor: "var(--border)", background: "var(--surface)", backdropFilter: "blur(18px)", WebkitBackdropFilter: "blur(18px)" }}>
        <button onClick={toggleSidebar} className={`flex w-full items-center rounded-xl p-1 text-left transition hover:bg-[var(--surface-soft)] ${sidebarCollapsed ? "justify-center" : "justify-between gap-2"}`} aria-label={sidebarCollapsed ? "展开侧栏" : "折叠侧栏"} title={sidebarCollapsed ? "展开侧栏" : "折叠侧栏"}>
          <Brand compact={sidebarCollapsed} />
          {!sidebarCollapsed && <span className="grid size-8 shrink-0 place-items-center rounded-lg muted"><span className="sr-only">折叠侧栏</span><PanelLeftClose size={17} /></span>}
        </button>
        <nav className="mt-9 space-y-1.5">
          {navItems.map(({ id, label, icon: Icon }) => (
            <Link key={id} href={pathForView(id)} onClick={beginNavigation} className={`ds-nav-item flex w-full items-center rounded-xl py-3 text-sm font-semibold ${sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"}`}
              aria-label={label} aria-current={view === id ? "page" : undefined} title={sidebarCollapsed ? label : undefined}
              data-active={view === id} data-compact={sidebarCollapsed}>
              <span className="ds-nav-glyph"><Icon size={21} strokeWidth={1.85} /></span> {!sidebarCollapsed && label}
            </Link>
          ))}
        </nav>
        <div className={`rail-tools ${sidebarCollapsed ? "left-3 right-3" : "left-4 right-4"}`}>
          <Link href={pathForView("settings")} onClick={beginNavigation} className={`ds-nav-item flex w-full items-center rounded-xl min-h-10 py-2.5 text-sm font-semibold ${sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"}`} data-active={view === "settings"} data-compact={sidebarCollapsed} aria-label="设置" title={sidebarCollapsed ? "设置" : undefined}>
            <span className="ds-nav-glyph"><SlidersHorizontal size={19} /></span> {!sidebarCollapsed && "设置"}
          </Link>
          <button onClick={() => setModal("recycle")} className={`ds-nav-item flex w-full items-center rounded-xl min-h-10 py-2.5 text-sm font-semibold muted hover:bg-[var(--surface-soft)] ${sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"}`} data-compact={sidebarCollapsed} aria-label="回收站" title={sidebarCollapsed ? "回收站" : undefined}><span className="ds-nav-glyph"><Trash2 size={19} /></span>{!sidebarCollapsed && "回收站"}</button>
          <Link href={pathForView("about")} onClick={beginNavigation} className={`ds-nav-item flex w-full items-center rounded-xl min-h-10 py-2.5 text-sm font-semibold ${sidebarCollapsed ? "justify-center px-0" : "gap-3 px-3"}`} data-active={view === "about"} data-compact={sidebarCollapsed} aria-label="关于" title={sidebarCollapsed ? `关于 v${APP_VERSION}` : undefined}><span className="ds-nav-glyph"><Info size={19} /></span>{!sidebarCollapsed && <>关于 <span className="ml-auto text-xs">v{APP_VERSION}</span></>}</Link>
        </div>
      </aside>

      <PageShell className="min-w-0">
        <header className="mobile-topbar mb-5 flex flex-wrap md:flex-nowrap items-center gap-2.5 border-b pb-4 md:gap-2 md:pb-3">
          <div className="mobile-only mr-auto"><Brand compact /></div>
          <div className={`mr-auto min-w-0 md:max-w-md md:flex-1 ${view === "items" ? "max-md:order-last max-md:w-full" : "desktop-only"}`}>
            <SearchBox results={app.inventoryResults} paths={app.paths} value={search} onChange={changeSearch} onSelect={openDetail} />
          </div>
          <button onClick={cycleTheme} className="btn-ghost grid size-11 min-h-11 place-items-center p-0 md:size-10 md:min-h-10" aria-label={`当前主题:${theme === "system" ? "跟随系统" : theme === "light" ? "浅色" : "深色"}`} title="切换主题">{theme === "system" ? <Monitor size={18} /> : theme === "light" ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button onClick={() => setModal("notifications")} className="btn-ghost relative grid size-11 min-h-11 place-items-center p-0 md:size-10 md:min-h-10" aria-label="查看提醒"><Bell size={18} />{lowStock.length + expiring.length + expired.length > 0 && <span className="absolute right-1.5 top-1.5 size-2 rounded-full" style={{ background: "var(--danger)" }} />}</button>
          <button onClick={() => setChatOpen(true)} className="btn-ghost flex size-11 min-h-11 items-center justify-center gap-2 whitespace-nowrap p-0 md:h-10 md:w-auto md:min-h-10 md:px-3" aria-label="AI 助手" title="归物助手"><Bot size={18} /><span className="hidden min-[1100px]:inline">AI 助手</span></button>{!readOnly && <button onClick={() => setModal("item")} aria-label="录入物品" title="录入物品" className="btn-primary flex h-11 min-h-11 items-center gap-1.5 whitespace-nowrap py-0 px-3 md:h-10 md:min-h-10 md:px-3"><Plus size={18} /><span className="hidden min-[1100px]:inline">录入物品</span></button>}
        </header>

        <AnimatePresence mode="wait">
          <motion.div key={view} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }} transition={{ duration: .22 }}>
            {children}
            {view === "settings" ? <SyncCenter /> : <>
              {pending > 0 && <div data-sync-banner="1" className="mb-3 text-sm" role="status">{pendingBannerText(pending, { offline, lastError: pendingError })}</div>}
              {app.queue.failed.length > 0 && <Link className="mb-3 block text-sm font-bold text-[var(--danger-strong)]" href={pathForView("settings")}>{app.queue.failed.length} 项未完成，前往同步中心处理</Link>}
            </>}
            {offline && <OfflineBanner lastSyncedAt={lastSyncedAt} now={now} />}
            {readOnly && <div className="mb-4 rounded-2xl px-3 py-2 text-xs font-bold" style={{ background: "var(--surface-soft)", color: "var(--muted)" }}>只读账号:可以查看和搜索,不能新增或修改数据。</div>}
            {loading ? <LoadingView /> : !data ? (
              <LoadFailedView message={loadError} onRetry={() => { setLoading(true); void refresh(); }} />
            ) : view === "dashboard" ? (
              <DashboardView data={{ ...data!, items: data!.items.filter((item) => item.quantity > 0) }} forecastItems={data!.items} now={now} lowStock={lowStock} expiring={expiring} expired={expired} pending={pendingShopping} totalValue={totalValue} onNavigate={openView} onEdit={openEdit} onOpenDetail={openDetail} onImageUpload={uploadItemImage} onDuplicate={duplicateItem} onConsume={consume} onDelete={removeItem} onAddRestock={addRestockSuggestion} onQr={setQrItem} onAi={setAiItem} onAlerts={() => setModal("notifications")} onCreate={() => setModal("item")} onMerge={mergeItems} aiAvailable={aiAvailable} onOpenCategory={(category) => { setSearch(""); app.resetItemScope(); changeCategoryFilter(category === "医药" ? "MEDICINE" : category); openView("items"); }} />
            ) : view === "items" ? (
              <ItemsView onRefresh={refresh} locationFilter={locationFilter} onChangeLocationFilter={changeLocationFilter} allItems={data!.items}
                stockFilter={app.stockFilter} setStockFilter={app.setStockFilter} resetScope={app.resetItemScope}
                paths={app.paths} results={app.inventoryResults} searchMatches={app.searchMatches}
                returnItemId={app.returnItemId} onReturned={app.setReturnItemId}
                usedUpItems={usedUpItems} itemsIgnoringCategory={itemsIgnoringCategory} locations={data!.locations} items={filteredItems} shopping={data!.shopping} search={search} setSearch={setSearch} filter={typeFilter} setFilter={changeTypeFilter} categoryFilter={categoryFilter} setCategoryFilter={changeCategoryFilter} onEdit={openEdit} onOpenDetail={openDetail} onImageUpload={uploadItemImage} onDuplicate={duplicateItem} onConsume={consume} onRemainingChange={updateRemaining} onPauseRestock={pauseRestock} onDelete={removeItem} onQr={setQrItem} onAi={setAiItem} onPrint={setPrintItems} onToast={setToast} onCopy={(item) => copyText(item.itemCode || item.id, "物品编号已复制")} onToggleShopping={toggleShopping} onFavoriteShopping={toggleFavoriteShopping} onAddShopping={() => setModal("shopping")} onCreate={(initialName) => {
                  setEntry({ key: 0, initialName });
                  setModal("item");
                }} onToastWithUndo={(message, undo) => { setToast(message); setToastAction({ label: "撤销", onClick: async () => { try { await undo(); setToastAction(null); setToast("已恢复"); await refresh(); } catch (error) { setToast(error instanceof Error ? error.message : "撤销失败"); } } }); }} onBatchAi={() => { if (!aiAvailable) { setToast(role === "ADMIN" ? "AI 还没配置,先到设置里填好 API Key 再批量识别" : "AI 还没配置,请联系管理员在设置里配置"); if (role === "ADMIN") openView("settings"); return; } setModal("batch-ai"); }} onDeleteShopping={removeShopping} />
            ) : view === "locations" ? (
              <LocationsView locations={data!.locations} items={data!.items} onAdd={() => { setEditingLocation(null); setModal("location"); }} onOpen={(name, id) => { setSearch(""); app.resetItemScope(); changeLocationFilter(id); openView("items"); }} onEdit={(location) => { setEditingLocation(location); setModal("location"); }} onToast={setToast} onRefresh={refresh} />
            ) : view === "audit" ? (
              <AuditView items={data!.items.filter((item) => item.quantity > 0)} locations={data!.locations} onRefresh={refresh} onToast={setToast} />
            ) : view === "tasks" ? (
              <TasksView tasks={tasks} onAdd={() => setModal("task")} onToggle={toggleTask} onDelete={deleteTask} />
            ) : view === "settings" ? <SettingsView role={role} onToast={setToast} onAbout={() => openView("about")} theme={theme} onThemeChange={setThemeMode} density={density} motionMode={motionMode} onDensityChange={(next) => { setDensity(next); localStorage.setItem("home-inventory-density", next); }} onMotionChange={(next) => { setMotionMode(next); localStorage.setItem("home-inventory-motion", next); }} /> : <AboutView />}
          </motion.div>
        </AnimatePresence>
      </PageShell>

      <nav aria-label="移动端主导航" className="mobile-only mobile-bottom-nav fixed bottom-0 left-0 right-0 z-30 grid grid-cols-5 gap-2 border-t px-2 pb-[max(8px,env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl" style={{ background: "color-mix(in srgb, var(--surface) 94%, transparent)", borderColor: "var(--border)" }}>
        {mobileNavItems.map(({ id, label, icon: Icon }) => {
          const active = view === id;
          // 这里刻意保留 <button> + openView():验收套件用
          // `nav[aria-label="移动端主导航"] button:has-text("设置")` 定位底栏,
          // 换成 <a> 会让 CSS 类型选择器失配;openView 内部走 router.push,
          // URL 与浏览器前进/后退同样是真路由。
          return <button key={id} type="button" onClick={() => openView(id)} aria-current={active ? "page" : undefined} data-active={active} className="ds-mobile-nav-item relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1 text-xs font-semibold transition"><span className="ds-mobile-nav-icon"><Icon size={19} strokeWidth={active ? 2.4 : 2} /></span><span>{label}</span></button>;
        })}

      </nav>

      <AnimatePresence>
        {modal === "item" && <ItemModal accountId={app.accountId} key={entry.key} initialName={entry.initialName} defaults={editing ? undefined : entry.defaults} onContinue={(defaults, queued) => {
          setEntry(({key}) => ({key: key + 1, defaults}));
          setToast(queued ? "已在本机排队，联网后同步" : "已录入，可继续添加");
        }} locations={data?.locations ?? []} allItems={data?.items ?? []} item={editing} aiAvailable={aiAvailable} canConfigureAi={!readOnly && role === "ADMIN"} onConfigureAi={() => { setEntry({key: 0}); closeModal(); openView("settings"); }} onClose={() => { setEntry({key: 0}); closeModal(); }} onCreate={addItem} onSaved={async (info?: { queued?: boolean }) => { setEntry({key: 0}); closeModal(); if (!info?.queued) setToast(editing ? "物品已更新" : "物品已录入"); await refresh(); }} />}
        {modal === "shopping" && <ShoppingModal onClose={closeModal} onAdd={addShoppingItem} />}
        {modal === "task" && <TaskModal onClose={closeModal} onSaved={async () => { closeModal(); setToast("任务已安排"); await refresh(); }} />}
        {modal === "location" && <LocationModal location={editingLocation} locations={data?.locations ?? []} onClose={closeModal} onSaved={async () => { const wasEditing = Boolean(editingLocation); closeModal(); setToast(wasEditing ? "空间已更新" : "新空间已创建"); await refresh(); }} />}
        {modal === "notifications" && <NotificationsModal lowStock={lowStock} expiring={expiring} expired={expired} onClose={closeModal} onOpenItem={(item) => { closeModal(); openEdit(item); }} onOpenDetail={(item) => { closeModal(); openDetail(item); }} onDispose={removeItem} weeklyReview={data?.preferences} onStartReview={() => { closeModal(); openView("audit"); }} onShopping={() => { closeModal(); openView("items"); }} />}
        {modal === "recycle" && <RecycleBinModal onClose={closeModal} onRestored={async () => { setToast("物品已恢复"); await refresh(); }} onToast={setToast} />}
        {modal === "batch-ai" && <BatchAiImport locations={data?.locations ?? []} onClose={closeModal} onSaved={async () => { await refresh(); }} onToast={setToast} />}
        {qrItem && <QrModal item={qrItem} onClose={() => setQrItem(null)} onPrint={() => { setQrItem(null); setPrintItems([qrItem]); }} />}
        {aiItem && <AiAssistantModal item={aiItem} onClose={() => setAiItem(null)} onApplied={async (message) => { setToast(message); await refresh(); }} />}
      </AnimatePresence>
      {!chatOpen && view !== "items" && <AssistantLauncher onOpen={() => setChatOpen(true)} />}
      {chatOpen && <AiChat onClose={() => { setChatOpen(false); setChatSeed(null); }} aiAvailable={aiAvailable} canConfigureAi={!readOnly && role === "ADMIN"} onConfigureAi={() => { setChatOpen(false); setChatSeed(null); openView("settings"); }} seed={chatSeed} items={(data?.items ?? []).map((item) => ({ id: item.id, name: item.name }))} onOpenItem={(id) => { const target = data?.items.find((item) => item.id === id); if (!target) return; setChatOpen(false); openDetail(target); }} />}
      {printItems && <PrintStudio items={printItems} onClose={() => setPrintItems(null)} />}
      {showWelcome && !loadError && <WelcomeModal hasDemoData={data?.items.some((item) => item.itemCode?.startsWith("INV-DEMO-")) ?? false} onClose={() => dismissWelcome()} onAction={(action) => dismissWelcome(action)} />}
      <AnimatePresence>{toast && <motion.div data-toast="1" initial={{ opacity: 0, y: 20, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%" }} exit={{ opacity: 0, y: 12, x: "-50%" }} role="status" aria-live="polite" className="fixed bottom-24 left-1/2 z-[70] flex w-max max-w-[calc(100vw-32px)] items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold text-white shadow-2xl md:bottom-8" style={{ background: "#24242d" }}><span className="min-w-0">{toast}</span>{toastAction && <button type="button" onClick={() => void toastAction.onClick()} className="min-h-11 shrink-0 rounded-lg px-3 py-1 text-xs font-black" style={{ background: "rgba(255,255,255,.16)" }}>{toastAction.label}</button>}</motion.div>}</AnimatePresence>
    </div>
  );
}

function AssistantLauncher({ onOpen }: { onOpen: () => void }) {
  const buttonSize = 48;
  const edge = 12;
  const bottomClearance = 96;
  const [mobile, setMobile] = useState(false);
  const [position, setPosition] = useState<AssistantPosition | null>(null);
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number; moved: boolean; position: AssistantPosition } | null>(null);
  const suppressClickRef = useRef(false);
  // A launcher pinned over a long list always ends up covering one row's action
  // buttons. Slide it away while the user scrolls down and bring it back as soon
  // as they scroll up, so taps land on the list instead of on the ball.
  const [dodging, setDodging] = useState(false);

  // 夹取规则住在 lib/assistant-position 里(纯函数,有单测):拖到屏幕外、换个屏幕尺寸之后
  // 「球还在看得见的地方」这件事就不再靠手拖验证了。
  const metrics = useCallback((): ViewportMetrics => ({ width: window.innerWidth, height: window.innerHeight, buttonSize, edge, bottomClearance }), []);
  const clampPosition = useCallback((candidate: AssistantPosition): AssistantPosition => clampAssistantPosition(candidate, metrics()), [metrics]);

  useEffect(() => {
    const restore = () => {
      const isMobile = window.matchMedia("(max-width: 767px)").matches;
      setMobile(isMobile);
      setDodging(false);
      if (!isMobile) return;
      try {
        const saved = JSON.parse(localStorage.getItem(assistantPositionStorageKey) || "null") as AssistantPosition | null;
        setPosition(clampPosition(saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : { x: window.innerWidth - buttonSize - edge, y: window.innerHeight - buttonSize - bottomClearance }));
      } catch {
        setPosition(clampPosition({ x: window.innerWidth - buttonSize - edge, y: window.innerHeight - buttonSize - bottomClearance }));
      }
    };
    restore();
    window.addEventListener("resize", restore);
    return () => window.removeEventListener("resize", restore);
  }, [clampPosition]);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!mobile) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top, moved: false, position: { x: bounds.left, y: bounds.top } };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!mobile || !drag || drag.pointerId !== event.pointerId) return;
    const next = clampPosition({ x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY });
    if (Math.abs(next.y - (position?.y ?? next.y)) > 4 || Math.abs(next.x - (position?.x ?? next.x)) > 4) drag.moved = true;
    drag.position = next;
    setPosition(next);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    if (drag.moved) {
      suppressClickRef.current = true;
      localStorage.setItem(assistantPositionStorageKey, JSON.stringify(drag.position));
    }
  };

  useEffect(() => {
    if (!mobile) return;
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - lastY) < 8) return;
      setDodging(y > lastY);
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [mobile]);

  const mobileStyle = mobile && position ? { left: position.x, top: position.y, right: "auto", bottom: "auto", background: "var(--primary)" } : { background: "var(--primary)" };
  return <button onClick={() => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } onOpen(); }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} className={`assistant-fab fixed bottom-[calc(76px+env(safe-area-inset-bottom))] right-4 z-[90] grid size-12 touch-none select-none place-items-center rounded-full text-[var(--on-primary)] shadow-xl transition-transform duration-200 hover:scale-105 md:bottom-5 md:right-5 md:size-14 ${dodging ? "pointer-events-none translate-x-[130%] opacity-0" : "translate-x-0 opacity-100"}`} style={mobileStyle} aria-label="打开归物助手" title="归物助手:可在手机上沿屏幕边缘拖动"><Bot size={21} /></button>;
}


/**
 * 首屏数据读不到时的界面。
 *
 * 此前这里会**崩成通用错误页**:provider 只是弹了 toast,而视图仍用 data! 渲染 → 渲染期抛错。
 * 结果是任何一次加载失败都只看到「页面没能加载出来 / 可以重试一次」,
 * 连「库结构比应用旧,请先运行 npm run db:push」这种照做就好的说明都被顶掉。
 */
function LoadFailedView({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div className="surface rounded-[var(--radius-card)] p-6 text-center sm:p-8" role="alert" data-load-failed="1">
      <h2 className="mb-0 text-lg font-black">没能读到家里的数据</h2>
      <p className="mx-auto mb-0 mt-2 max-w-[46ch] text-sm leading-6" data-error-source={message ? "server" : undefined}>
        {message ?? "可能是网络或服务暂时不可用。数据没有被改动。"}
      </p>
      <button type="button" onClick={onRetry} className="btn-primary mx-auto mt-5 flex min-h-11 items-center justify-center gap-2 px-5">
        <RefreshCw size={16} /> 重新加载
      </button>
    </div>
  );
}
