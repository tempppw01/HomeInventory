// 「还有几天 / 几天前」这类**天数**文案 —— 纯函数,零依赖。
//
// 与 lib/relative-time(「刚刚 / 3 分钟前」,按真实经过时间)分工不同:这里只处理
// 「按自然日算的天数差」,复数与边界都由调用方算好。
//
// 为什么要单独抽出来:日期选择器里的这段文案原本写在组件内部,过去那侧一律写
// 「已过期 N 天」—— 那是保质期的说法。同一个选择器还给「任务的下次日期」用,
// 任务拖到昨天就会显示「已过期 1 天」,像在说食品保质期。现在过去那侧的说法
// 由调用方声明("expired" / "ago"),文案本身可单测。

export type PastDayHint = "expired" | "ago";

/** 天数为 0 说「今天」,未来说「还有 N 天」,过去按 pastHint 说「已过期 N 天」或「N 天前」。 */
export function relativeDayText(diff: number, pastHint: PastDayHint = "expired"): string {
  if (!Number.isFinite(diff)) return "";
  if (diff === 0) return "今天";
  if (diff > 0) return `还有 ${diff} 天`;
  return pastHint === "ago" ? `${-diff} 天前` : `已过期 ${-diff} 天`;
}