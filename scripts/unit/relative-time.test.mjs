// 相对时间文案的单测:
//   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";

import { relativeTimeText } from "../../src/lib/relative-time.ts";
import { relativeDayText } from "../../src/lib/relative-day.ts";

const NOW = new Date("2026-11-19T12:00:00");
const ago = (ms) => new Date(NOW.getTime() - ms);

test("一分钟内说「刚刚」", () => {
  assert.equal(relativeTimeText(ago(0), NOW), "刚刚");
  assert.equal(relativeTimeText(ago(59_000), NOW), "刚刚");
});

test("一小时内按分钟", () => {
  assert.equal(relativeTimeText(ago(3 * 60_000), NOW), "3 分钟前");
  assert.equal(relativeTimeText(ago(59 * 60_000), NOW), "59 分钟前");
});

test("一天内按小时", () => {
  assert.equal(relativeTimeText(ago(2 * 3600_000), NOW), "2 小时前");
  assert.equal(relativeTimeText(ago(23 * 3600_000), NOW), "23 小时前");
});

test("一天到一周按天,昨天单独说", () => {
  assert.equal(relativeTimeText(ago(25 * 3600_000), NOW), "昨天");
  assert.equal(relativeTimeText(ago(3 * 86400_000), NOW), "3 天前");
});

test("跨零点后仍按经过时间换算:3 天零 1 小时前就是「3 天前」,不能说成 4 天前", () => {
  // 这一条对应 verify-item-detail 里「相对时间按时刻算(3 天前,不是 4 天前)」。
  // 曾经把天级改成「按本地日历日相减」,结果 73 小时前会被说成「4 天前」——
  // 「上次补货」读起来比实际更久;两种口径在「跨零点但不足 24 小时」这一格必然冲突,
  // 所以只保留一条:说「多久以前」就按经过时间说。
  const now = new Date(2026, 10, 30, 0, 12, 0);
  assert.equal(relativeTimeText(new Date(now.getTime() - (3 * 86400_000 + 3600_000)), now), "3 天前");
  const nearMidnight = new Date(2026, 10, 19, 0, 30, 0);
  const twoDaysAgoLate = new Date(2026, 10, 17, 23, 55, 0); // 24 小时 35 分钟前
  assert.equal(relativeTimeText(twoDaysAgoLate, nearMidnight), "昨天", "不足 48 小时就说昨天 —— 这是刻意的取舍");
});

test("超过一周给日期", () => {
  assert.equal(relativeTimeText(new Date("2026-10-02T12:00:00"), NOW), "10/2");
});

test("按自然日的天数文案:今天 / 还有 N 天 / 过去那侧的说法由调用方定", () => {
  // 由来:日期选择器里过去那侧一律写「已过期 N 天」,而同一个选择器也给
  // 「任务的下次日期」用 —— 任务拖到昨天会显示「已过期 1 天」,像在说保质期。
  assert.equal(relativeDayText(0), "今天");
  assert.equal(relativeDayText(1), "还有 1 天");
  assert.equal(relativeDayText(30), "还有 30 天");
  assert.equal(relativeDayText(-1), "已过期 1 天");
  assert.equal(relativeDayText(-3, "expired"), "已过期 3 天");
  assert.equal(relativeDayText(-1, "ago"), "1 天前");
  assert.equal(relativeDayText(-20, "ago"), "20 天前");
  assert.equal(relativeDayText(Number.NaN), "", "脏数据不产出一句假话");
});

test("空值与坏数据返回 null", () => {
  assert.equal(relativeTimeText(null), null);
  assert.equal(relativeTimeText(undefined), null);
  assert.equal(relativeTimeText("not-a-date"), null);
});

test("接受字符串时间", () => {
  assert.equal(relativeTimeText("2026-11-19T11:30:00", NOW), "30 分钟前");
});

test("未来时间不显示负数", () => {
  assert.equal(relativeTimeText(new Date(NOW.getTime() + 5 * 60_000), NOW), "刚刚");
});
test("跨年的日期必须带上年份(否则「12/20」会被读成今年)", () => {
  // 用途是「上次补货」「AI 结论算于」这类字段 —— 只写月/日会让人把它当成今年。
  const now = new Date(2026, 10, 19, 12, 0, 0);
  assert.equal(relativeTimeText(new Date(2025, 11, 20, 12, 0, 0), now), "2025/12/20");
  assert.equal(relativeTimeText(new Date(2024, 0, 3, 12, 0, 0), now), "2024/1/3");
  // 同年仍然只写月/日(不啰嗦)
  assert.equal(relativeTimeText(new Date(2026, 9, 2, 12, 0, 0), now), "10/2");
});
