import { localDateOf, localDateString } from "@/lib/local-date";

// 包装日期保持原值，展示和提醒取两者中较早的一天。
export function effectiveExpiry(item: { expiryDate?: Date | string | null; openedOn?: string | null; openDays?: number | string | null; type?: string }) {
  const printed = localDateOf(item.expiryDate);
  const days = Number(item.openDays);
  if (item.type === "DURABLE" || !item.openedOn || !Number.isInteger(days) || days < 1 || days > 3650) return printed;
  const day = new Date(item.openedOn + "T12:00:00");
  if (!Number.isFinite(day.getTime())) return printed;
  day.setDate(day.getDate() + days);
  const opened = localDateString(day);
  return printed && printed < opened ? printed : opened;
}

export function validTradeCode(code: string) {
  if (!/^(?:[0-9]{8}|[0-9]{12,14})$/.test(code) || /^0+$/.test(code)) return false;
  return [...code].reverse().reduce((sum, n, index) => sum + Number(n) * (index % 2 ? 3 : 1), 0) % 10 === 0;
}
