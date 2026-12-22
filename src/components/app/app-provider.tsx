"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DashboardData, HouseholdTask, Item, Location, ShoppingItem } from "@/types";

import { useConfirm } from "@/components/confirm-dialog";
import { saveRemaining, type SaveRemaining } from "@/components/remaining-control";
import { ReadOnlyContext, View, ThemeMode, ItemQuickFilter, compressImage, returnStateKey, readReturnState, welcomeStorageKey, legacyWelcomeStorageKeys, normalizedItemName, expiryDays, request, ExpiryWindowContext } from "@/components/shared";
import { pathForTarget, pathForView, viewForPath } from "@/components/app/routes";
import { isCountUnit, isLiquidConsumable } from "@/lib/item-metrics";
import { needsColdStorage, pickVisibleItems, type StockFilter } from "@/lib/item-visibility";
import { matchesSearch, searchTerms } from "@/lib/item-search";
import { locationPathsById } from "@/lib/location-path";
import { accountQueue, isRetryable, makeOperation, oldest, shouldAttemptNow, shouldQueue, type OutboxOperation } from "@/lib/outbox-core";
import { deleteOperation, listOperations, putOperation } from "@/lib/outbox-idb";
import { localDateString } from "@/lib/local-date";
import { parseAutoBackupMarker, serializeAutoBackupMarker, shouldAttemptAutoBackup } from "@/lib/auto-backup-schedule";
import { isLowStock } from "@/lib/low-stock";
import { findPendingPurchase } from "@/lib/shopping-list";
import { locationSubtreeIds } from "@/lib/location-tree";
import { isExpiredDays, isExpiringSoonDays } from "@/lib/expiry-status";
import { cachedAtFromHeaders, syncedAtFromResponse } from "@/lib/offline-snapshot";
import { PREFERENCE_LIMITS } from "@/lib/preference-limits";

export type ModalKind = "item" | "shopping" | "location" | "task" | "notifications" | "recycle" | "batch-ai" | null;
export type Role = "ADMIN" | "MEMBER" | "VIEWER" | null;
export type Density = "comfortable" | "compact";
export type MotionMode = "standard" | "reduced";
export type ToastAction = { label: string; onClick: () => void } | null;

/**
 * 应用状态与动作的唯一来源。
 *
 * 这里原来整块长在 InventoryAppShell 里(549 行的文件里,状态、网络、外壳、
 * 弹窗全混在一起)。拆出来之后:
 * - provider 负责数据、过滤、主题、弹窗开关与所有 mutation;
 * - chrome 只负责渲染外壳与弹窗;
 * - 视图的切换交给 URL(usePathname),不再有 "view" state 这个第二事实来源。
 */
function useAppState() {
  const router = useRouter();
  const pathname = usePathname();
  const view = viewForPath(pathname);
  const pathnameRef = useRef(pathname);
  useEffect(() => { pathnameRef.current = pathname; }, [pathname]);

  const [data, setData] = useState<DashboardData | null>(null);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<ItemQuickFilter>("ALL");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [stockFilter, setStockFilter] = useState<StockFilter>("live");
  const [returnItemId, setReturnItemId] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [editing, setEditing] = useState<Item | null>(null);
  const [editingLocation, setEditingLocation] = useState<Location | null>(null);
  const [qrItem, setQrItem] = useState<Item | null>(null);
  const [printItems, setPrintItems] = useState<Item[] | null>(null);
  const [aiItem, setAiItem] = useState<Item | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [toastAction, setToastAction] = useState<ToastAction>(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [showWelcome, setShowWelcome] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  // 空间筛选:按空间(含其子空间)精确过滤,而不是拿空间名去搜文字。
  const [locationFilter, setLocationFilter] = useState<string>("ALL");
  const changeLocationFilter = useCallback((next: string) => { setLocationFilter(next); }, []);
  // 从别处(物品详情等)打开助手时带一个预设问题:预填到输入框,由用户决定发不发。
  const [chatSeed, setChatSeed] = useState<string | null>(null);
  const openChatWith = useCallback((question: string) => { setChatSeed(question); setChatOpen(true); }, []);
  // 默认折叠:首屏把注意力留给内容;用户手动切换过之后会记住自己的选择。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const [density, setDensity] = useState<Density>(() => typeof window !== "undefined" && localStorage.getItem("home-inventory-density") === "compact" ? "compact" : "comfortable");
  const [motionMode, setMotionMode] = useState<MotionMode>(() => typeof window !== "undefined" && localStorage.getItem("home-inventory-motion") === "reduced" ? "reduced" : "standard");
  const [now, setNow] = useState(() => Date.now());
  const [accountId, setAccountId] = useState("");
  const [role, setRole] = useState<Role>(null);
  const readOnly = role === "VIEWER";

  useEffect(() => {
    let active = true;
    request<{ user?: { id: string; role?: "ADMIN" | "MEMBER" | "VIEWER" } | null }>("/api/auth/session")
      .then((result) => { if (active) { setRole(result?.user?.role ?? null); setAccountId(result?.user?.id ?? ""); } })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const askConfirm = useConfirm();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !document.querySelector('[role="dialog"]')) {
        const input = document.getElementById("global-search");
        if (!input?.getClientRects().length) return;
        event.preventDefault();
        input.focus();
        if (input instanceof HTMLInputElement) input.select();
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  // A snapshot younger than this is reused when the user only navigates. Every
  // mutation still refetches explicitly through refresh().
  const snapshotMaxAgeMs = 15_000;
  const lastLoadedAt = useRef(0);
  // 首屏/刷新失败的原因。有它在,界面才能给出「为什么读不到、该怎么办」,而不是崩成通用错误页。
  const [loadError, setLoadError] = useState<string | null>(null);
  // 离线状态与「上次成功同步的时间」(阶段 1:离线看得见数据,但必须标明是快照)。
  // 时间戳在**每次成功拉到数据时**写:它代表用户手里这份数据什么时候从服务器来的,
  // 不是「我们什么时候联过网」—— 有网却一直没刷新时,两者能差很远。
  const [offline, setOffline] = useState(false);
  /** 待同步的离线操作条数(徽章上显示的就是它)。 */
  const [queueRows, setQueueRows] = useState<OutboxOperation[]>([]);
  const [queueError, setQueueError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const sending = useRef(false);
  const queue = accountQueue(queueRows, accountId);
  const pending = queue.pending.length;
  const pendingError = oldest(queue.pending)?.lastError ?? null;
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const pendingLoad = useRef<Promise<void> | null>(null);

  const markSynced = useCallback((serverCachedAt?: string | null) => {
    // 直连服务器时 serverCachedAt 是 null(响应头里没有戳)——那就是现在;
    // 断网时数据来自 SW 缓存,必须记**那份缓存的真实抓取时刻**,
    // 否则重开页面会把 5 分钟前的缓存说成「刚刚同步的」(阶段 5 真实浏览器实测到的坑)。
    const value = syncedAtFromResponse(serverCachedAt);
    setLastSyncedAt(value);
    try { localStorage.setItem("guiwu:lastSyncedAt", value); } catch { /* 隐私模式写不了就算了 */ }
  }, []);

  const refresh = useCallback(async () => {
    try {
      let cachedAt: string | null = null;
      const result = await request<DashboardData>("/api/dashboard", undefined, (response) => {
        cachedAt = cachedAtFromHeaders(response.headers);
      });
      lastLoadedAt.current = Date.now();
      markSynced(cachedAt);
      setData(result);
      setLoadError(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : "载入失败";
      setLoadError(message);
      setToast(message);
    } finally {
      setLoading(false);
    }
  }, [markSynced]);

  // 离线 / 在线:界面要能说清「你看的是快照」,并且**恢复网络后自动重新拉一次** ——
  // 这就是「有网时自动同步」在读这一侧的第一步(写那一侧在阶段 2 的待发队列)。
  useEffect(() => {
    const sync = () => setOffline(!navigator.onLine);
    sync();
    const onOnline = () => { sync(); void refresh(); };
    const onOffline = () => sync();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); };
  }, [refresh]);

  // Service Worker 刚接管时补拉一次数据。
  // 首次访问的那次导航发生在它接管**之前**,那次 dashboard 请求它没经手、也就没缓存;于是
  // 「第一次访问就断网」会看到外壳 + 快照横幅却没有数据(2026-11-28 CI 实测:离线页里没出现
  // 在线时看得见的那件物品)。接管后再拉一次,快照就进了缓存 —— 这正是用户第二次打开时想要的东西。
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onControllerChange = () => { void refresh(); };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    return () => navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
  }, [refresh]);

  // Navigation, filtering and the focus/visibility wake-up used to each fire a
  // full dashboard refetch. Home servers answer slowly, so switching tabs felt
  // like a reload every time. Reuse a recent snapshot and collapse simultaneous
  // callers into a single request.
  const ensureFresh = useCallback(() => {
    if (pendingLoad.current) return pendingLoad.current;
    if (Date.now() - lastLoadedAt.current < snapshotMaxAgeMs) return Promise.resolve();
    const promise = refresh().finally(() => { if (pendingLoad.current === promise) pendingLoad.current = null; });
    pendingLoad.current = promise;
    return promise;
  }, [refresh]);

  useEffect(() => {
    let active = true;
    let cachedAt: string | null = null;
    request<DashboardData>("/api/dashboard", undefined, (response) => {
      cachedAt = cachedAtFromHeaders(response.headers);
    })
      .then((result) => { if (active) { lastLoadedAt.current = Date.now(); markSynced(cachedAt); setData(result); } })
      .then((result) => { if (active) setLoadError(null); return result; })
      .catch((error) => { if (active) { const message = error instanceof Error ? error.message : "载入失败"; setLoadError(message); setToast(message); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [markSynced]);
  // 会话中途失效:任何写操作拿到 401 都会触发这个事件(见 components/shared.tsx 的 request)。
  // 以前用户只看到一句「请先登录」,弹窗停着、页面上却没有任何回到登录的入口 —— 只能自己猜要刷新。
  // 这里给一个明确的按钮:重新登录(整页跳转,未登录时首页就是登录表单)。
  useEffect(() => {
    const onExpired = () => {
      setToast("登录已过期,请重新登录");
      setToastAction({ label: "重新登录", onClick: () => window.location.assign("/") });
    };
    window.addEventListener("home-inventory:session-expired", onExpired);
    return () => window.removeEventListener("home-inventory:session-expired", onExpired);
  }, []);
  useEffect(() => {
    const key = "home-inventory-auto-backup-check";
    if (role !== "ADMIN") return;
    const today = localDateString();
    const marker = parseAutoBackupMarker(localStorage.getItem(key));
    // 判断交给纯函数(lib/auto-backup-schedule):今天成功过就不再发;今天刚失败过则过半小时再试。
    if (!shouldAttemptAutoBackup(marker, today, Date.now())) return;
    fetch("/api/backup/auto", { method: "POST" })
      .then((response) => {
        // 只有**成功**才记「今天已完成」。此前标记写在判断 response.ok 之前 ——
        // 一次 500 或会话过期就会把今天标成已备份,这天再也不会重试(家里当天就没有自动备份)。
        if (!response.ok) throw new Error(`服务器返回 ${response.status}`);
        localStorage.setItem(key, serializeAutoBackupMarker({ lastSuccessDate: today, lastFailureDate: null, lastFailureAt: null }));
      })
      // 失败要说出来:以前这里是 .catch(() => undefined),连续几天没备份用户也看不出来。
      .catch((error) => {
        // 记下「失败」而不是「已完成」—— 半小时后的下一次打开还会再试。
        localStorage.setItem(key, serializeAutoBackupMarker({ lastSuccessDate: marker.lastSuccessDate, lastFailureDate: today, lastFailureAt: Date.now() }));
        setToast(`自动备份没做成:${error instanceof Error ? error.message : "未知原因"} —— 稍后会自动再试;也可以现在到「设置 · 数据安全」手动导出一份`);
      });
  }, [role]);

  // Real navigation now happens through the URL. The shell still fires the same
  // progress events and reuses the recent snapshot, so switching tabs feels the
  // way it did when it was a state write.
  const beginNavigation = useCallback(() => {
    window.dispatchEvent(new CustomEvent("home-inventory:progress", { detail: "start" }));
    void ensureFresh();
    window.requestAnimationFrame(() => window.setTimeout(() => window.dispatchEvent(new CustomEvent("home-inventory:progress", { detail: "done" })), 200));
  }, [ensureFresh]);
  const openView = useCallback((target: View | string) => {
    beginNavigation();
    router.push(pathForTarget(target));
  }, [beginNavigation, router]);

  const changeTypeFilter = useCallback((nextFilter: ItemQuickFilter) => {
    setTypeFilter(nextFilter);
    // 类型切换后重置分类,避免从“医药”切回“全部”时仍被旧分类条件卡住。
    setCategoryFilter(nextFilter === "MEDICINE" ? "MEDICINE" : "ALL");
  }, []);
  const changeCategoryFilter = useCallback((nextFilter: string) => {
    setCategoryFilter(nextFilter);
  }, []);
  const resetItemScope = (stock: StockFilter = "live") => {
    setTypeFilter("ALL");
    setCategoryFilter("ALL");
    setLocationFilter("ALL");
    setStockFilter(stock);
  };
  useEffect(() => {
    const saved = localStorage.getItem("home-inventory-sidebar-collapsed");
    if (saved === null) return;
    const frame = requestAnimationFrame(() => setSidebarCollapsed(saved === "true"));
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void ensureFresh();
    };
    const timer = window.setInterval(() => { if (navigator.onLine) refreshWhenVisible(); }, 30000);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [ensureFresh]);
  // 首次进入直接展示概览，避免欢迎弹窗阻断主要任务。
  useEffect(() => {
    localStorage.setItem(welcomeStorageKey, "seen");
    legacyWelcomeStorageKeys.forEach((key) => localStorage.removeItem(key));
  }, []);
  useEffect(() => {
    const saved = localStorage.getItem("home-inventory-theme") as ThemeMode | null;
    const next = saved ?? "system";
    const frame = requestAnimationFrame(() => {
      setTheme(next);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { document.documentElement.dataset.theme = theme === "system" ? (media.matches ? "dark" : "light") : theme; };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    document.documentElement.dataset.density = density;
    document.documentElement.dataset.motion = motionMode;
  }, [density, motionMode]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => { setToast(null); setToastAction(null); }, toastAction ? 5200 : 2600);
    return () => clearTimeout(timer);
  }, [toast, toastAction]);

  // 从 /items/[id] 返回时恢复离开前的视图、搜索与筛选:视图现在靠 URL 还原,
  // 其余条件仍走同一份 sessionStorage 快照。
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      // 只有实际执行恢复时才消费快照，避免 Strict Mode 的首次清理把快照丢掉。
      const saved = readReturnState();
      if (saved.view) {
        const href = pathForView(saved.view);
        if (href !== pathnameRef.current) router.replace(href);
      }
      if (typeof saved.search === "string") setSearch(saved.search);
      if (saved.typeFilter) setTypeFilter(saved.typeFilter);
      if (typeof saved.categoryFilter === "string") setCategoryFilter(saved.categoryFilter);
      if (typeof saved.locationFilter === "string") setLocationFilter(saved.locationFilter);
      if (saved.stockFilter === "cold" || saved.stockFilter === "usedUp") setStockFilter(saved.stockFilter);
      if (saved.view === "items" && typeof saved.itemId === "string") setReturnItemId(saved.itemId);
    });
    return () => cancelAnimationFrame(frame);
  }, [router]);

  const setThemeMode = (next: ThemeMode) => {
    setTheme(next);
    localStorage.setItem("home-inventory-theme", next);
  };
  const cycleTheme = () => setThemeMode(theme === "light" ? "dark" : theme === "dark" ? "system" : "light");
  const toggleSidebar = () => {
    setSidebarCollapsed((current) => {
      const next = !current;
      localStorage.setItem("home-inventory-sidebar-collapsed", String(next));
      return next;
    });
  };

  // 选中某个空间时,把它的所有子空间一起算进范围(吊柜里的东西也算厨房的)。
  // 判定收口在 lib/location-tree 的 locationSubtreeIds:空间卡上的「N 件」用的是同一个函数,
  // 否则卡片与点进去看到的件数会各说一个数(实测「厨房 1」点进去是 2 件)。
  const spaceScope = useMemo(() => {
    if (!data || locationFilter === "ALL") return null;
    return locationSubtreeIds(data.locations, locationFilter);
  }, [data, locationFilter]);

  const paths = useMemo(() => locationPathsById(data?.locations ?? []), [data?.locations]);
  // 全屋文本匹配只做一次。下拉、筛选和空结果恢复都从这里取，避免每输入一个字又扫几遍备注。
  const searchMatches = useMemo(() => {
    const terms = searchTerms(search);
    const rows = data?.items ?? [];
    return terms.length ? rows.filter((item) => matchesSearch(item, terms, paths.get(item.locationId ?? ""))) : rows;
  }, [data?.items, paths, search]);
  const itemFilters = useMemo(
    () => ({ search: "", typeFilter, categoryFilter, spaceScope }),
    [typeFilter, categoryFilter, spaceScope],
  );
  const filteredItems = useMemo(() => pickVisibleItems(searchMatches, itemFilters, "live"), [searchMatches, itemFilters]);
  // 分类轨道上每个分类的「N 件」必须等于点它之后屏幕上的件数 —— 所以计数要**排除分类本身**这一个条件
  // (空间/类型/搜索照算):直接用 filteredItems 的话,选中某分类后其他分类会因为列表里只剩这一类而变成 0 甚至消失,
  // 用户就再也切不回去了(2026-11-28 真机实测:厨房里「饮品 4」点下去只给 2 件)。
  const itemsIgnoringCategory = useMemo(
    () => pickVisibleItems(searchMatches, { ...itemFilters, categoryFilter: "ALL" }, stockFilter === "usedUp" ? "usedUp" : "live"),
    [searchMatches, itemFilters, stockFilter],
  );
  // 已用完(0 件)的物品另有入口(物品页的「已用完」):它们按设计不在物品页、搜索、回收站里,
  // 于是空间删不掉、补货也无从下手(v0.1.112 实测),但也不能让它们挤进「还在用」那份列表。
  const usedUpItems = useMemo(() => pickVisibleItems(searchMatches, itemFilters, "usedUp"), [searchMatches, itemFilters]);
  const inventoryResults = useMemo(() => {
    if (stockFilter === "usedUp") return usedUpItems;
    return stockFilter === "cold" ? filteredItems.filter(needsColdStorage) : filteredItems;
  }, [stockFilter, filteredItems, usedUpItems]);

  const lowStock = data?.preferences?.lowStockReminder === false ? [] : (data?.items ?? []).filter((item) => isLowStock(item, now));
  const pendingShopping = (data?.shopping ?? []).filter((item) => item.status === "PENDING");
  const tasks = data?.tasks ?? [];
  // 兜底值取与「家庭偏好」同一份默认(此前这里写 14、设置里默认 7、判定函数默认 30 —— 三个默认值)
  const expiryReminderDays = data?.preferences?.expiryReminderDays ?? PREFERENCE_LIMITS.expiryReminderDays.fallback;
  const expiring = (data?.items ?? []).filter((item) => item.quantity > 0 && item.type === "CONSUMABLE" && item.expiryDate && isExpiringSoonDays(expiryDays(item, now), expiryReminderDays));
  const expired = (data?.items ?? []).filter((item) => item.quantity > 0 && item.type === "CONSUMABLE" && item.expiryDate && isExpiredDays(expiryDays(item, now)));

  // 辅助信息平时不打扰:只有「已经有东西过期」这种关键时刻才自动弹出提醒,
  // 而且每天最多一次,避免每次打开都被拦住。
  useEffect(() => {
    if (loading || expired.length === 0 || modal !== null || showWelcome) return;
    // 用**本地**日历日,而不是 UTC:UTC 日界在东八区是早上 8 点,
    // 那样「每天最多一次」会跨过 8 点被重置 —— 7:50 弹一次、8:10 又弹一次。
    const localDay = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`;
    const key = `home-inventory-expiry-notice-${localDay}`;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "seen");
    // 通过 rAF 触发,避免在 effect 里同步 setState 造成级联渲染。
    const frame = requestAnimationFrame(() => setModal("notifications"));
    return () => cancelAnimationFrame(frame);
  }, [loading, expired.length, modal, showWelcome]);
  const totalValue = (data?.items ?? []).reduce((sum, item) => sum + (item.price ?? 0) * item.quantity, 0);

  const toggleTask = async (task: HouseholdTask) => { try { setToastAction(null); const previousDueAt = task.dueAt; await request("/api/tasks", { method: "PATCH", body: JSON.stringify({ id: task.id, action: "toggle" }) }); setToast(task.recurrence === "NONE" ? "任务已完成" : "已完成,本次任务已顺延"); setToastAction({ label: "撤销", onClick: async () => { try { await request("/api/tasks", { method: "PATCH", body: JSON.stringify({ id: task.id, action: "undo", previousDueAt }) }); setToastAction(null); setToast("任务已恢复为待办"); await refresh(); } catch (error) { setToast(error instanceof Error ? error.message : "撤销失败"); } } }); await refresh(); } catch (error) { setToast(error instanceof Error ? error.message : "更新任务失败"); } };
  const deleteTask = async (task: HouseholdTask) => { if (!(await askConfirm(`确定删除任务「${task.title}」吗?删除后无法恢复。`, { title: "删除任务", confirmLabel: "删除任务", tone: "danger" }))) return; try { await request("/api/tasks", { method: "PATCH", body: JSON.stringify({ id: task.id, action: "delete" }) }); setToast("任务已删除"); await refresh(); } catch (error) { setToast(error instanceof Error ? error.message : "删除任务失败"); } };

  const openEdit = (item: Item) => { setEditing(item); setModal("item"); };
  const openDetail = (item: Item) => {
    try {
      window.sessionStorage.setItem(returnStateKey, JSON.stringify({
        view, search, typeFilter, categoryFilter, locationFilter, stockFilter, itemId: item.id,
      }));
    } catch { /* 禁用会话存储时仍可查看详情 */ }
    window.location.assign(`/items/${encodeURIComponent(item.id)}`);
  };
  const uploadItemImage = async (item: Item, file?: File) => {
    if (!file) return;
    try {
      const compressed = await compressImage(file);
      const form = new FormData(); form.append("file", compressed);
      const response = await fetch("/api/upload", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "上传失败");
      await request(`/api/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ imageUrl: result.url }) });
      setToast(`${item.name} 的图片已更新`); await refresh();
    } catch (error) { setToast(error instanceof Error ? error.message : "图片上传失败"); }
  };
  const duplicateItem = async (item: Item) => {
    try {
      await request<Item>("/api/items", { method: "POST", body: JSON.stringify({
        name: `${item.name}(副本)`, category: item.category, type: item.type,
        quantity: isCountUnit(item.unit) ? 1 : item.quantity, minQuantity: item.minQuantity,
        remainingPercent: item.remainingPercent, unit: item.unit, price: item.price,
        purchaseDate: item.purchaseDate, expiryDate: item.expiryDate, imageUrl: item.imageUrl,
        locationId: item.locationId, notes: item.notes, aiSummary: item.aiSummary,
        aiStorageAdvice: item.aiStorageAdvice, aiUsageAdvice: item.aiUsageAdvice,
        aiReplenishmentAdvice: item.aiReplenishmentAdvice,
      }) });
      setToast(`${item.name} 已复制为新物品`);
      await refresh();
    } catch (error) { setToast(error instanceof Error ? error.message : "复制物品失败"); }
  };
  const copyText = async (value: string, message: string) => { try { await navigator.clipboard.writeText(value); setToast(message); } catch { setToast("复制失败,请手动复制"); } };
  const removeShopping = async (id: string) => {
    const entry = (data?.shopping ?? []).find((item) => item.id === id);
    if (!(await askConfirm(`确定删除采购项「${entry?.name ?? "这一项"}」吗?`, { title: "删除采购项", confirmLabel: "删除", tone: "danger" }))) return;
    try {
      await request(`/api/shopping/${id}`, { method: "DELETE" });
      setToast(`${entry?.name ?? "采购项"} 已从采购清单移除`);
      await refresh();
    } catch (error) { setToast(error instanceof Error ? error.message : "删除采购项失败"); }
  };

  const refreshQueue = useCallback(async () => {
    try { setQueueRows(await listOperations()); setQueueError(""); }
    catch { setQueueError("无法读取本机队列，请检查浏览器存储权限"); }
  }, []);

  const flushQueue = useCallback(async (options: { respectBackoff?: boolean; retryId?: string } = {}) => {
    if (!accountId || sending.current) return;
    sending.current = true;
    setSyncing(true);
    try {
      const send = async () => {
        const rows = accountQueue(await listOperations(), accountId);
        const work = options.retryId ? rows.failed.filter(r => r.opId === options.retryId) : rows.pending;
        let changed = false;
        let undo: { id: string; label: string } | undefined;
        for (const row of work) {
          if (options.respectBackoff && !shouldAttemptNow(row)) break;
          try {
            const receipt = await request<{ activityId?: string }>(row.url, { method: row.method, body: row.body === null ? undefined : JSON.stringify(row.body),
              headers: { "x-guiwu-op-id": row.opId, "x-guiwu-account": accountId } });
            if (row.url.endsWith("/consume") && receipt?.activityId) undo = { id: receipt.activityId, label: row.label };
          } catch (error) {
            const status = (error as { status?: number })?.status ?? null;
            const blocked = !isRetryable(status) && status !== 401;
            const lastError = error instanceof Error ? error.message : "发送失败";
            await putOperation({ ...row, attempts: row.attempts + 1, lastAttemptAt: Date.now(), lastError, blocked });
            if (!blocked) break;
            undo = undefined;
            setToast(row.label + " 未完成，已保留在同步中心");
            changed = true;
            continue;
          }
          await deleteOperation(row.opId);
          changed = true;
        }
        if (changed) await refresh();
        if (undo) {
          const { id, label } = undo;
          setToast(label + " · 已同步");
          setToastAction({ label: "撤销消耗", onClick: async () => {
            setToastAction(null);
            try {
              await request(`/api/activity/${id}/undo`, { method: "POST" });
              setToast("已恢复到原批次");
              await refresh();
            } catch (error) { setToast(error instanceof Error ? error.message : "撤销失败"); }
          } });
        }
      };
      if (navigator.locks) await navigator.locks.request("guiwu-outbox", send);
      else await send();
      await refreshQueue();
    } catch { setQueueError("同步中断，请检查本机存储后重试"); }
    finally { sending.current = false; setSyncing(false); }
  }, [accountId, refresh, refreshQueue]);

  // 进入页面、恢复联网、以及每 30 秒各试一次(离线时这些尝试都会安静地留在队列里)
  useEffect(() => {
    // 首次读队列**延后一个 tick**:effect 里同步 setState 会触发级联渲染(lint 直接拦下了这一条),
    // 而且队列是 I/O,本来也不该卡着首帧。
    const initial = window.setTimeout(() => {
      if (accountId && navigator.onLine) void flushQueue({ respectBackoff: true });
      else void refreshQueue();
    }, 0);
    const onOnline = () => { void flushQueue(); };
    // 周期重试要按退避来(见 outbox-core 的 shouldAttemptNow);恢复联网是明确的重试信号,不等。
    const timer = window.setInterval(() => { void flushQueue({ respectBackoff: true }); }, 30_000);
    window.addEventListener("online", onOnline);
    return () => { window.clearTimeout(initial); window.removeEventListener("online", onOnline); window.clearInterval(timer); };
  }, [accountId, flushQueue, refreshQueue]);

  const closeModal = () => { setModal(null); setEditing(null); setEditingLocation(null); };

  const consume = async (item: Item) => {
    if (isLiquidConsumable(item)) {
      setToast(`${item.name} 请通过卡片下方的余量条记录使用进度`);
      return;
    }
    if (item.quantity <= 0) return;
    if (!accountId) { setToast("尚未确认账号，请联网后重试"); return; }
    const operation = makeOperation({ method: "POST", url: `/api/items/${item.id}/consume`, label: `消耗 1 ${item.unit} · ${item.name}` });
    // 队列优先:先记下来(离线不丢),再立刻试着发。界面先乐观减一,用户马上看到反馈。
    try { await putOperation({ ...operation, accountId }); } catch { setToast("本机存储不可用，未扣减库存"); return; }
    setData((current) => current ? { ...current, items: current.items.map((entry) => entry.id === item.id ? { ...entry, quantity: Math.max(0, entry.quantity - 1) } : entry) } : current);
    setToast(`${item.name} 已记下,联网后自动同步`);
    setToastAction(null);
    await refreshQueue();
    await flushQueue();
  };


  const updateRemaining: SaveRemaining = async (item, remainingPercent) => {
    if (readOnly || item.quantity <= 0 || item.remainingPercent === remainingPercent) return;
    setToastAction(null);
    try {
      const { updated, undo } = await saveRemaining(item, remainingPercent);
      setData(current => current ? { ...current, items: current.items.map(row => row.id !== item.id ? row : {
        ...row, remainingPercent: updated.remainingPercent, updatedAt: updated.updatedAt, consumeRate: updated.consumeRate,
      }) } : current);
      setToast(`${item.name} 余量已更新为 ${updated.remainingPercent}%`);
      if (undo) setToastAction({ label: "撤销", onClick: async () => {
        setToastAction(null);
        try {
          await undo();
          setToast(`已恢复到 ${item.remainingPercent}%`);
        } catch (error) {
          setToast(error instanceof Error ? error.message : "撤销失败，请核对余量");
        }
        await refresh();
      } });
      void refresh();
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 409) await refresh();
      throw error; // 让卡片保留刚才调好的数值，用户可以重试或取消。
    }
  };

  // 合并重复物品:后端会算好合计数量/最早保质期并做软删除,前端只负责确认与刷新。
  const mergeItems = async (keepId: string, mergeIds: string[]) => {
    try {
      const result = await request<{ merged: string }>("/api/items/merge", { method: "POST", body: JSON.stringify({ keepId, mergeIds }) });
      await refresh();
      setToast(result?.merged ?? "已合并");
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "合并失败");
      return false;
    }
  };

  const removeItem = async (item: Item) => {
    if (!(await askConfirm(`确定将“${item.name}”移入回收站吗?`, { title: "移入回收站", confirmLabel: "移入回收站" }))) return;
    await request(`/api/items/${item.id}`, { method: "DELETE" });
    // 手滑是家用场景最常见的误操作:5 秒内可以从 toast 直接恢复,不必去回收站翻。
    setToast(`「${item.name}」已移入回收站`);
    setToastAction({ label: "撤销", onClick: async () => { try { await request(`/api/items/${item.id}/restore`, { method: "POST" }); setToastAction(null); setToast(`「${item.name}」已恢复`); await refresh(); } catch (error) { setToast(error instanceof Error ? error.message : "撤销失败"); } } });
    await refresh();
  };


  /**
   * 暂停 / 恢复某件物品的补货提醒(days 传 null 表示恢复)。
   * 这个字段一直存在、客户端也尊重它,但此前没有任何入口能设置 —— 用户根本开不了这个功能。
   */
  const pauseRestock = async (item: Item, days: number | null) => {
    try {
      const until = days === null ? null : new Date(Date.now() + days * 86400000).toISOString();
      await request(`/api/items/${item.id}`, { method: "PATCH", body: JSON.stringify({ restockPausedUntil: until }) });
      await refresh();
      setToast(days === null ? "已恢复补货提醒" : `已暂停补货提醒 ${days} 天`);
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "操作失败");
      return false;
    }
  };
  const addRestockSuggestion = async (item: Item) => {
    // 已经在清单里就别再「加」一份:清单上的数量是**合并**出来的,而按钮上写的是「加入采购清单」。
    // 实测(2026-11-27)在概览首屏连点两次,清单上的 4 盒变成 8 盒(建议补的量本来就是 4 盒)。
    // 首屏现在不会再给这种按钮(见 dashboard-view 的 lowStockFocus),这里兜住 AI 建议卡片那条路径。
    const existing = findPendingPurchase(data?.shopping ?? [], item.name, item.unit);
    if (existing) { setToast(`「${item.name}」已经在采购清单里了(${existing.quantity} ${existing.unit})`); return; }
    const quantity = isLiquidConsumable(item) ? 1 : Math.max(item.minQuantity - item.quantity, 1);
    try {
      await request("/api/shopping", { method: "POST", body: JSON.stringify({ name: item.name, quantity, unit: item.unit, category: item.category, priority: 2, source: "restock-suggestion" }) });
      setToast(`${item.name} 已加入采购清单`);
      await refresh();
    } catch (error) { setToast(error instanceof Error ? error.message : "加入采购清单失败"); }
  };

  /**
   * 加入采购清单 —— 离线也能记下来(队列接的第二个动作,第一个是「用掉」)。
   *
   * 和「用掉」不同的一点:这一条必须把**服务端的校验错误原样交给弹窗**显示,
   * 所以不是无条件"先入队",而是:先带着同一把 opId 直发;只有**拿不到响应**
   * (status === null,即断网/连接被掐)才入队。
   *
   * 关键是那个 opId **直发和入队用的是同一个** —— 万一响应在路上丢了
   * (服务端其实已经建好了),重放时服务端认得出这个号,不会多建一条。
   * 「点一次、清单里多两条」这种正是幂等要挡的事。
   */
  /**
   * 录入物品 —— 离线也能记下来(队列接的第三个动作)。
   *
   * 与「加入采购清单」同一套规矩:在线时带**同一把 opId 直发**,只有拿不到响应才入队 ——
   * 校验类的错误(名称不合法等)必须原样回到弹窗:入队重放一次还是被拒,而它会把队列里
   * 后面的操作一起堵住。opId 两边共用,则保证"响应在路上丢了"不会变成"家里多一件"。
   *
   * 这里**不做乐观插入**:离线时列表里不会先冒出一件半成品。那会让人以为自己已经录进去了;
   * 横幅会如实说「有 N 条改动还没同步」,联网后它自己出现。
   */
  const addItem = async (payload: Record<string, unknown>, name: string) => {
    const operation = makeOperation({ method: "POST", url: "/api/items", body: payload, label: (payload.restock ? "补货 · " : "录入物品 · ") + name });
    try {
      await request(operation.url, { method: "POST", body: JSON.stringify(payload), headers: { "x-guiwu-op-id": operation.opId, "x-guiwu-account": accountId } });
      await refresh();
      return { ok: true as const, queued: false };
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : null;
      if (!shouldQueue(status)) return { ok: false as const, message: error instanceof Error ? error.message : "保存失败" };
      if (!accountId) return { ok: false as const, message: "账号尚未确认，请联网后重试" };
      try { await putOperation({ ...operation, accountId }); }
      catch { return { ok: false as const, message: "无法保存离线操作，请检查浏览器存储权限" }; }
      setToast(`「${name}」已记下,联网后自动录入`);
      setToastAction(null);
      await refreshQueue();
      return { ok: true as const, queued: true };
    }
  };

  const addShoppingItem = async (input: { name: string; quantity: number; unit: string }) => {
    const body = { name: input.name, quantity: input.quantity, unit: input.unit, priority: 1, source: "manual" };
    const operation = makeOperation({ method: "POST", url: "/api/shopping", body, label: `加入采购清单 · ${input.name}` });
    try {
      await request(operation.url, { method: "POST", body: JSON.stringify(body), headers: { "x-guiwu-op-id": operation.opId, "x-guiwu-account": accountId } });
      setToast(`「${input.name}」已加入采购清单`);
      await refresh();
      return { ok: true as const };
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : null;
      // 拿不到响应才算"离线待发";服务端明确拒绝(校验不过等)把原话交给弹窗,别入队
      if (!shouldQueue(status)) return { ok: false as const, message: error instanceof Error ? error.message : "加入清单失败" };
      if (!accountId) return { ok: false as const, message: "账号尚未确认，请联网后重试" };
      try { await putOperation({ ...operation, accountId }); }
      catch { return { ok: false as const, message: "无法保存离线操作，请检查浏览器存储权限" }; }
      setToast(`「${input.name}」已记下,联网后自动加入采购清单`);
      setToastAction(null);
      await refreshQueue();
      return { ok: true as const };
    }
  };

  const toggleShopping = async (item: ShoppingItem) => {
    const status = item.status === "PENDING" ? "PURCHASED" : "PENDING";
    let replenishItemId: string | undefined;
    // 买到了就该问一句要不要入库 —— 以前只对「补货建议」来的采购项问,
    // 手动加的采购项(家里牛奶喝完了随手记一笔)反而没有这个引导。
    if (status === "PURCHASED") {
      const matches = (data?.items ?? []).filter((entry) => normalizedItemName(entry.name) === normalizedItemName(item.name));
      if (matches.length === 1) {
        const label = item.source === "restock-suggestion" ? "要同时补货到原物品吗?" : "要把它加进库存吗?";
        if (await askConfirm(`“${item.name}”已买到。${label}`, { title: "顺便入库", confirmLabel: "入库" })) replenishItemId = matches[0].id;
      }
    }
    const result = await request<{ stocked?: boolean; reverted?: boolean }>(`/api/shopping/${item.id}`, { method: "PATCH", body: JSON.stringify({ status, replenishItemId }) });
    // 按服务端的真实结果说话:重复点「已购买」不会再入一次库,撤销会把库存退回去。
    setToast(
      result?.stocked
        ? "采购已完成,并已入库"
        : result?.reverted
          ? "已撤销采购,库存已退回"
          : status === "PURCHASED"
            ? "采购项已完成(之前已入过库,这次没有重复加)"
            : "已恢复为待采购",
    );
    // 误点「已购买」是最容易发生的操作失误,给一次撤销机会(与删除物品、消耗的交互保持一致)。
    setToastAction(status === "PURCHASED" ? { label: "撤销", onClick: async () => {
      try {
        await request(`/api/shopping/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: "PENDING" }) });
        setToast("已恢复为待采购");
        setToastAction(null);
        await refresh();
      } catch {
        setToast("撤销失败,请手动改回待采购");
      }
    } } : null);
    await refresh();
  };
  const toggleFavoriteShopping = async (item: ShoppingItem) => {
    await request(`/api/shopping/${item.id}`, { method: "PATCH", body: JSON.stringify({ isFavorite: !item.isFavorite }) });
    setToast(item.isFavorite ? "已取消常买标记" : "已加入常买清单");
    await refresh();
  };

  const dismissWelcome = useCallback((action?: "item" | "location" | "shopping") => {
    localStorage.setItem(welcomeStorageKey, "seen");
    setShowWelcome(false);
    if (action === "item") setModal("item");
    else if (action === "location") setModal("location");
    else if (action === "shopping") setModal("shopping");
  }, []);

  return {
    data, loading, refresh, ensureFresh, aiAvailable: data?.aiAvailable ?? false,
    // 加载失败的原因(界面据此给出可照做的说明)
    loadError, setLoading,
    // 临期窗口:物品卡片与提醒中心要用同一个值(此前卡片硬编码 30 天)
    expiryReminderDays,
    setToastAction,
    view, pathname, openView, beginNavigation,
    search, setSearch, typeFilter, categoryFilter, changeTypeFilter, changeCategoryFilter, filteredItems, usedUpItems, itemsIgnoringCategory, offline, lastSyncedAt,
    locationFilter, changeLocationFilter, stockFilter, setStockFilter, resetItemScope,
    searchMatches, inventoryResults, paths, returnItemId, setReturnItemId,
    accountId, readOnly, role, lowStock, pendingShopping, tasks, expiring, expired, totalValue, now,
    theme, setThemeMode, cycleTheme, density, setDensity, motionMode, setMotionMode,
    sidebarCollapsed, toggleSidebar,
    modal, setModal, editing, setEditing, editingLocation, setEditingLocation, closeModal,
    qrItem, setQrItem, aiItem, setAiItem, printItems, setPrintItems,
    chatOpen, setChatOpen, chatSeed, setChatSeed, openChatWith, showWelcome, dismissWelcome,
    toast, toastAction, setToast,
    openEdit, openDetail, uploadItemImage, duplicateItem, copyText, removeShopping, consume, pending, pendingError,
    queue, queueError, syncing, refreshQueue, updateRemaining, flushQueue, removeItem, mergeItems, pauseRestock, addRestockSuggestion, addItem, addShoppingItem, toggleShopping, toggleFavoriteShopping,
    toggleTask, deleteTask,
  };
}

export type AppContextValue = ReturnType<typeof useAppState>;

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const value = useAppState();
  return (
    <AppContext.Provider value={value}>
      <ReadOnlyContext.Provider value={value.readOnly}>
        {/* 临期窗口跟用户设置走:物品卡片此前硬编码 30 天,与提醒中心的「提前 N 天」不一致 */}
        <ExpiryWindowContext.Provider value={value.expiryReminderDays}>{children}</ExpiryWindowContext.Provider>
      </ReadOnlyContext.Provider>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp 必须在 AppProvider 内部使用");
  return value;
}
