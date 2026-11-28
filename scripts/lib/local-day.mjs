// 「本地日历日」—— 与 `src/lib/local-date.ts` 同一个口径。
//
// 为什么验收脚本也需要它:套件会拿「今天」去跟应用按**本地日**算出来的日期比,
// 而 `new Date().toISOString().slice(0, 10)` 给的是 **UTC 日** ——
// 在东八区的 00:00~08:00 之间比用户的今天**早一天**,断言于是假红。
//
// 实测(2026-11-29 03:27,本机 UTC+8):
//   scripts/verify-date-picker.mjs 的「到「今天」就停住,不会跑到未来」判红:
//   焦点=2026-11-29(应用按本地日 clamp)、脚本的今天=2026-11-28(UTC 日)。
//   CI 跑在 UTC 上,两边一致,所以这类错在那里永远不会暴露。
// 同一类坑更早还踩过一次:verify-search-history-and-backup 用 UTC 日去拼自动备份的文件名。

/** 本地日历日 YYYY-MM-DD。 */
export function localDateString(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

/** 相对今天偏移若干天的本地日历日(按日历加减,不按毫秒,跨月/跨年不出错)。 */
export function localDayOffset(days, from = new Date()) {
  const shifted = new Date(from);
  shifted.setDate(shifted.getDate() + days);
  return localDateString(shifted);
}
