"use client";

import { Archive, Bath, CookingPot, House, Map, Package, Sofa, Warehouse, ListChecks, ShoppingBasket, Milk, SprayCan, Tv, Laptop, Shirt, Pill, Tent, PackageOpen, ScanLine, SlidersHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { createContext } from "react";
import type { Item, ItemType, Location } from "@/types";
import { usageDays } from "@/lib/item-metrics";
import { EXPIRING_SOON_DAYS, daysUntilLocalDay } from "@/lib/expiry-status";
import { APP_VERSION } from "@/lib/version";
import { networkFailureMessage } from "@/lib/network-failure";
import { isMedicineCategory, MEDICINE_CATEGORIES } from "@/lib/categories";
import { normalizedPurchaseName } from "@/lib/shopping-list";
import { IMAGE_COMPRESSION_STEPS, MAX_IMAGE_BYTES, compressionStep } from "@/lib/image-limits";

import { DatePickerPreset } from "@/components/date-picker";
export const ReadOnlyContext = createContext(false);

/** 临期窗口(天):来自用户设置的「保质期提前 N 天」,默认沿用 30 天 */
export const ExpiryWindowContext = createContext(EXPIRING_SOON_DAYS);

export type View = "dashboard" | "items" | "locations" | "tasks" | "audit" | "settings" | "about";
export type ThemeMode = "light" | "dark" | "system";
export type ItemQuickFilter = "ALL" | ItemType | "MEDICINE";
export type AssistantPosition = { x: number; y: number };
export type ItemDraft = {
  barcode: string; lotNumber: string; openedOn: string; openDays: string; serialNumber: string; warrantyUntil: string; loanedTo: string; returnOn: string;
  name: string; category: string; type: ItemType; quantity: number; minQuantity: number; remainingPercent: number;
  unit: string; price: string; purchaseDate: string; expiryDate: string; locationId: string; notes: string; imageUrl: string;
  aiSummary: string; aiStorageAdvice: string; aiUsageAdvice: string; aiReplenishmentAdvice: string;
};
export type SavedItemTemplate = Pick<ItemDraft, "name" | "category" | "type" | "quantity" | "minQuantity" | "remainingPercent" | "unit" | "expiryDate" | "locationId" | "notes"> & { id: string; usedAt: number };

export const emptyDraft: ItemDraft = {
  barcode: "", lotNumber: "", openedOn: "", openDays: "", serialNumber: "", warrantyUntil: "", loanedTo: "", returnOn: "",
  name: "", category: "日用", type: "DURABLE", quantity: 1, minQuantity: 0, remainingPercent: 100,
  unit: "件", price: "", purchaseDate: "", expiryDate: "", locationId: "", notes: "", imageUrl: "",
  aiSummary: "", aiStorageAdvice: "", aiUsageAdvice: "", aiReplenishmentAdvice: "",
};

export async function compressImage(file: File): Promise<File> {
  // 上限只认 lib/image-limits 那一份(服务端用的是同一个数),别在这里再抄一个 5MB。
  if (file.size <= MAX_IMAGE_BYTES && file.type === "image/gif") return file;
  const bitmap = await createImageBitmap(file);
  let best: File | null = null;
  try {
    // 按档位逐次降级:**压完仍超过服务端上限就再降一档**,而不是压一次就交给上传去撞墙。
    for (let attempt = 0; attempt < IMAGE_COMPRESSION_STEPS.length; attempt += 1) {
      const { maxSide, quality } = compressionStep(attempt);
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) return best ?? file;
      best = new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg", lastModified: Date.now() });
      if (best.size <= MAX_IMAGE_BYTES) return best;
    }
    return best ?? file;
  } finally {
    bitmap.close();
  }
}

export const navItems = [
  { id: "dashboard" as View, label: "概览", icon: House },
  { id: "items" as View, label: "物品", icon: PackageOpen },
  { id: "tasks" as View, label: "任务", icon: ListChecks },
  { id: "locations" as View, label: "空间", icon: Map },
  { id: "audit" as View, label: "盘点", icon: ScanLine },
];
// 移动端五个一级入口:概览 / 物品 / 空间 / 任务 / 设置。以前没有「空间」,
// 移动端完全进不去空间管理;悬浮加号与顶栏的「录入物品」重复,一并去掉。
export const mobileNavItems = [...navItems.filter((item) => item.id !== "audit"), { id: "settings" as View, label: "设置", icon: SlidersHorizontal }];

export const iconMap = { Package, CookingPot, Sofa, Bath, Warehouse };

// 分类图标:此前概览、物品卡、搜索浮层各自用 emoji 当缩略图,渲染尺寸和风格都不一致。
// 统一交给 Lucide 图标(与全站图标语言一致),emoji 只保留给用户自定义内容。
export const categoryIconMap: Record<string, LucideIcon> = {
  日用: ShoppingBasket,
  食品: CookingPot,
  饮品: Milk,
  清洁: SprayCan,
  家电: Tv,
  数码: Laptop,
  衣物: Shirt,
  医药: Pill,
  户外: Tent,
  其他: Package,
};
export const categories = ["日用", "食品", "饮品", "清洁", "家电", "数码", "衣物", "医药", ...MEDICINE_CATEGORIES, "户外", "其他"];
export const units = ["件", "个", "盒", "瓶", "罐", "袋", "卷", "包", "台", "kg", "L", "ml", "g", "斤", "片", "支", "板", "桶", "套", "双", "箱", "本", "张", "米"];
export const commonItemTemplates = [
  { keywords: ["冷冻", "虾", "饺子", "雪糕", "冰淇淋"], category: "食品", type: "CONSUMABLE" as ItemType, locationKeywords: ["冷冻", "冰箱"] },
  { keywords: ["牛奶", "酸奶", "鸡蛋", "蔬菜", "水果", "豆腐"], category: "食品", type: "CONSUMABLE" as ItemType, locationKeywords: ["冷藏", "冰箱"] },
  { keywords: ["可乐", "矿泉水", "饮料", "咖啡", "茶"], category: "饮品", type: "CONSUMABLE" as ItemType, locationKeywords: ["冷藏", "餐边", "厨房"] },
  { keywords: ["洗衣液", "洗洁精", "消毒液", "清洁剂", "纸巾", "湿巾"], category: "清洁", type: "CONSUMABLE" as ItemType, locationKeywords: ["洗衣", "清洁", "浴室", "卫生间"] },
  { keywords: ["退烧药", "感冒药", "创可贴", "药", "口罩"], category: "医药", type: "CONSUMABLE" as ItemType, locationKeywords: ["药箱", "医药"] },
] as const;
// The item detail page is a separate route, so coming back used to reset the
// view, the search box and the filters. Remember them for the trip there.
export const returnStateKey = "home-inventory-return-state";
export type ReturnState = {
  view?: View;
  search?: string;
  typeFilter?: ItemQuickFilter;
  categoryFilter?: string;
  locationFilter?: string;
  stockFilter?: import("@/lib/item-visibility").StockFilter;
  itemId?: string;
};
export function readReturnState(): ReturnState {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.sessionStorage.getItem(returnStateKey);
    if (!raw) return {};
    window.sessionStorage.removeItem(returnStateKey);
    return JSON.parse(raw) as ReturnState;
  } catch {
    return {};
  }
}

export const welcomeStorageKey = "home-inventory-welcome-seen";
export const legacyWelcomeStorageKeys = ["home-inventory-welcome-0.0.1"];
export const assistantPositionStorageKey = "home-inventory-ai-assistant-position-v1";
export const itemTemplateStorageKey = "home-inventory-item-templates-v1";

export function dateInputValue(daysFromToday = 0) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 「N 个月后」按自然月对齐:今天是 11-13 就是 12-13,而不是固定 +30 天。
 * 31 号遇到没有 31 号的月份会夹到该月最后一天(3-31 + 1 个月 = 4-30)。
 */
export function monthOffsetDays(months: number) {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const target = new Date(today.getFullYear(), today.getMonth() + months, today.getDate());
  if (target.getDate() !== today.getDate()) target.setDate(0);
  return Math.round((target.getTime() - start.getTime()) / 86400000);
}

// 快捷项按语义分组:采购只能发生在过去,保质期发生在未来,任务从今天往后。
export const purchaseDatePresets = (): DatePickerPreset[] => [
  { label: "今天", days: 0 },
  { label: "昨天", days: -1 },
  { label: "3 天前", days: -3 },
  { label: "上周", days: -7 },
  { label: "1 个月前", days: monthOffsetDays(-1) },
];
export const expiryDatePresets = (): DatePickerPreset[] => [
  { label: "3 天后", days: 3 },
  { label: "1 周后", days: 7 },
  { label: "1 个月后", days: monthOffsetDays(1) },
  { label: "3 个月后", days: monthOffsetDays(3) },
  { label: "半年后", days: monthOffsetDays(6) },
  { label: "1 年后", days: monthOffsetDays(12) },
];
export const taskDatePresets = (): DatePickerPreset[] => [
  { label: "今天", days: 0 },
  { label: "明天", days: 1 },
  { label: "1 周后", days: 7 },
  { label: "1 个月后", days: monthOffsetDays(1) },
];

/** 购入日期的相对反馈用「N 天前买的」,而不是保质期那套「已过期 N 天」。 */
export function purchaseAgeLabel(value: string) {
  const days = usageDays(value);
  if (!days) return null;
  if (days <= 1) return "今天买的";
  if (days <= 30) return `${days - 1} 天前买的`;
  const months = Math.max(1, Math.round((days - 1) / 30));
  return `约 ${months} 个月前买的`;
}

export function isMoneyInput(value: string) {
  return /^(?:\d+)?(?:[.,]\d{0,2})?$/.test(value);
}

/**
 * 金额输入框的值 → 数字。
 *
 * 空串必须回 null:Number("") === 0,而调用点写的是「不是 null 就写回」的写法
 * (item-modal 的 onBlur),于是「点一下单价框又离开」会把空框写成 0.00 —— 用户没填价格,
 * 却存下一件 0 元的东西,并因此多出一条 ¥0 采购记录。实测:valueBefore="" → valueAfterBlur="0.00"。
 */
export function moneyValue(value: string) {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const amount = Number(trimmed.replace(",", "."));
  return Number.isFinite(amount) ? amount : null;
}

export function normalizedItemName(value: string) {
  // 实现在 lib/shopping-list:名字归一只有一套(去空白 + 忽略大小写),两处各写一遍迟早会漂开。
  return normalizedPurchaseName(value);
}

export function locationPath(location: Location | null | undefined, locations: Location[]) {
  if (!location) return "未设置位置";
  const names = [location.name];
  let parentId = location.parentId;
  let guard = 0;
  while (parentId && guard < 8) {
    const parent = locations.find((entry) => entry.id === parentId);
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parentId;
    guard += 1;
  }
  return names.join(" / ");
}

export function findCommonItemTemplate(name: string) {
  const normalized = normalizedItemName(name);
  return commonItemTemplates.find((template) => template.keywords.some((keyword) => normalized.includes(keyword))) ?? null;
}

/** 到期日那一行的文案。天数来自 lib/expiry-status 的唯一一份算法(见 expiryDays)。 */
/**
 * 还剩几天到期 —— 交给 lib/expiry-status 的**唯一一份**自然日算法。
 *
 * 这里原本自己算一遍(`(本地零点 - 本地零点) / 86400000`),与 daysUntilLocalDay
 * 一字不差地并存:expiry-status 的注释里甚至写着「应用里其它地方(shared.tsx 的 expiryDays)
 * 用的就是这个口径,这里保持一致」—— 靠人去保持一致,迟早会走散。
 */
export function expiryDays(item: Item, now = Date.now()) {
  return daysUntilLocalDay(item.expiryDate!, now);
}

export function expiryDateLabel(item: Item, now = Date.now()) {
  const days = expiryDays(item, now);
  if (days < 0) return `已过期 ${Math.abs(days)} 天`;
  if (days === 0) return "今天到期";
  if (days === 1) return "明天到期";
  return `还剩 ${days} 天`;
}

export function expiryAdvice(item: Item) {
  if (isMedicineCategory(item.category)) return "核对后处理";
  if (["食品", "饮品"].includes(item.category)) return "优先食用";
  if (item.category === "清洁") return "尽快使用";
  return "尽快处理";
}

export function expiryGroupLabel(date: string, now = Date.now()) {
  const target = new Date(date);
  const days = daysUntilLocalDay(target, now);
  if (days < 0) return "已经过期";
  if (days === 0) return "今天";
  if (days === 1) return "明天";
  return target.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric", weekday: "short" });
}

/**
 * `onResponse` 是给「离线快照」用的:响应是 SW 从缓存里端出来的时候,头里带着它真正的抓取时刻
 * (见 lib/offline-snapshot 与 public/sw.js)。调用方只在成功响应上收到回调,
 * 免得拿一个失败响应的头去冒充「刚同步过」。
 */
export async function request<T>(url: string, options?: RequestInit, onResponse?: (response: Response) => void): Promise<T> {
  const retryable = !options?.method || ["GET", "PATCH", "DELETE"].includes(options.method.toUpperCase());
  for (let attempt = 0; attempt < (retryable ? 2 : 1); attempt++) {
    try {
      const response = await fetch(url, { ...options, headers: { "Content-Type": "application/json", ...options?.headers } });
      const text = await response.text();
      const result = text ? JSON.parse(text) : {};
      if (!response.ok) {
        // 标记「这是服务端给的说明」:错误页要原样呈现它(比如库结构旧时要照做的命令),
        // 而 JS 自身的异常仍然走那套「稍后重试」的安抚文案。
        const failure = new Error(result.error || "操作失败");
        Object.assign(failure, {
          fromServer: true,
          status: response.status,
          code: typeof result.code === "string" ? result.code : undefined,
        });
        // 会话中途失效(别的设备改了密码、管理员踢下线、30 天到期)时,服务端只说「请先登录」。
        // 实测:录入弹窗里就显示这四个字,弹窗停着、内容还在,而**页面上没有任何回到登录的入口** ——
        // 用户只能自己猜「刷新一下」。这里把话说全,并通知外壳挂一个「重新登录」的入口。
        if (response.status === 401) {
          try {
            window.dispatchEvent(new CustomEvent("home-inventory:session-expired"));
          } catch { /* 老浏览器/非浏览器环境:下面这句话仍然够用 */ }
          throw Object.assign(new Error("登录已过期,请刷新页面后重新登录"), {
            fromServer: true,
            status: 401,
            code: "SESSION_EXPIRED",
          });
        }
        throw failure;
      }
      onResponse?.(response);
      return result as T;
    } catch (error) {
      // 校验、权限与版本冲突需要用户处理，原样再发只会多等一次。
      const rejected = error instanceof Error && "status" in error && typeof error.status === "number" && error.status < 500;
      if (attempt === 0 && retryable && !rejected) continue;
      const message = error instanceof Error ? error.message : "网络请求失败";
      // 断网 / 连不上 / 响应被截断:三种含义不同,交给纯函数翻译(见 src/lib/network-failure.ts)。
      // 只重写"网络层失败"这几种;服务端返回的错误原样抛出,别弄丢 fromServer / status / code。
      const translated = networkFailureMessage(message, typeof navigator === "undefined" ? true : navigator.onLine);
      if (translated) throw new Error(translated);
      throw error;
    }
  }
  throw new Error("操作失败");
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="flex items-center gap-2.5"><div className="grid size-10 place-items-center rounded-2xl text-[var(--on-primary)] shadow-lg" style={{ background: "var(--primary)" }}><Archive size={21} /></div>{!compact && <div><div className="flex items-center gap-2 text-lg font-black tracking-tight">归物 <span className="rounded-md px-1.5 py-0.5 text-[9px] font-bold" style={{ background: "var(--primary-soft)", color: "var(--primary)" }}>v{APP_VERSION}</span></div><div className="text-xs font-semibold tracking-[.18em] muted">HOME INVENTORY</div></div>}</div>;
}

