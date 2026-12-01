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

  // 天级一律按**真实经过时间**换算,不按日历日。
  //
  // 这里曾经改成「按本地日历日相减」,理由是「凌晨时会把前天说成昨天」;
  // 但那会走向另一头:73 小时前(3 天零 1 小时)的记录会被说成「4 天前」——
  // 界面上「上次补货」这类字段会被读成比实际更久以前,而 verify-item-detail
  // 早就把「按时刻算(3 天前,不是 4 天前)」写成了断言。两种口径在
  // 「跨零点但不足 24 小时」这一格必然冲突(日历数 = 经过天数 + 1),
  // 所以只保留一条:**说「多久以前」就按经过时间说**。
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;

  // 超过一周给日期。**跨年必须带年份**:只写「12/20」会被读成今年,
  // 而「上次补货」「AI 结论算于」这类字段的全部意义就是「什么时候」。
  if (date.getFullYear() !== now.getFullYear()) return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
  return `${date.getMonth() + 1}/${date.getDate()}`;
}