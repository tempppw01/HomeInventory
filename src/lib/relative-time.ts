// 相对时间文案 —— 纯函数,零依赖。
//
// 用来回答「这份 AI 结论是刚算的还是很久以前算的」,精确到分钟没有意义,
// 所以近处说「刚刚 / N 分钟前」,远处直接给日期。

export function relativeTimeText(value: string | Date | null | undefined, now: Date = new Date()): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  if (!Number.isFinite(time)) return null;

  const diffMs = now.getTime() - time;
  // 未来时间(时区/时钟偏差)按「刚刚」处理,不要显示「-3 分钟前」这种怪话
  if (diffMs < 60_000) return "刚刚";

  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;

  // 小时级仍按真实经过时间表达;超过一天后,「昨天/几天前」按本地日历日计算,
  // 不用 24 小时块,否则凌晨附近可能把前天误说成昨天。
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dateDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const calendarDays = Math.round((today.getTime() - dateDay.getTime()) / 86400000);
  if (calendarDays === 1) return "昨天";
  if (calendarDays < 7) return `${calendarDays} 天前`;

  return `${date.getMonth() + 1}/${date.getDate()}`;
}