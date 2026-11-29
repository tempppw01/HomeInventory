// 悬浮球位置规则的单测:
//   npm run test:unit
//
// 由来:这个球在手机上可以拖着放,位置存在本机。规则原先内联在组件里(useCallback),
// 只能靠人拖着试;而「拖出屏幕就再也点不到」正是这类按钮最典型的毛病 —— 尤其换屏幕尺寸之后。

import { test } from "node:test";
import assert from "node:assert/strict";

import { clampAssistantPosition, defaultAssistantPosition } from "../../src/lib/assistant-position.ts";

const metrics = (width, height, overrides = {}) => ({ width, height, buttonSize: 48, edge: 12, bottomClearance: 96, ...overrides });

test("拖到右下角外面会被夹回看得见的范围", () => {
  const clamped = clampAssistantPosition({ x: 9999, y: 9999 }, metrics(390, 844));
  assert.deepEqual(clamped, { x: 390 - 48 - 12, y: 844 - 48 - 96 });
  const negative = clampAssistantPosition({ x: -50, y: -50 }, metrics(390, 844));
  assert.deepEqual(negative, { x: 12, y: 12 });
});

test("竖屏拖到底、再横过来:球仍在可视区里", () => {
  const portrait = clampAssistantPosition({ x: 300, y: 700 }, metrics(390, 844));
  assert.deepEqual(portrait, { x: 300, y: 700 }, "竖屏内本来就在范围内,不该被动");
  // 同样的坐标放到矮得多的横屏视口里 → y 必须被拉回来
  const landscape = clampAssistantPosition(portrait, metrics(844, 390));
  assert.equal(landscape.y, 390 - 48 - 96);
  assert.ok(landscape.y + 48 <= 390, "球(含自身高度)必须在视口内");
});

test("视口比球还小时也给一个有效坐标,不返回负数或 NaN", () => {
  const tiny = clampAssistantPosition({ x: 500, y: 500 }, metrics(40, 80));
  assert.deepEqual(tiny, { x: 12, y: 12 });
  for (const value of Object.values(tiny)) assert.ok(Number.isFinite(value) && value >= 0);
});

test("脏数据(坐标不是有限数)落回右下角默认位,而不是留在原地", () => {
  const dirty = clampAssistantPosition({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, metrics(390, 844));
  assert.deepEqual(dirty, defaultAssistantPosition(metrics(390, 844)));
});

test("默认位置就在右下角,且留出了底栏空间", () => {
  const position = defaultAssistantPosition(metrics(390, 844));
  assert.equal(position.x, 390 - 48 - 12);
  assert.equal(position.y, 844 - 48 - 96);
  assert.ok(position.y + 48 <= 844 - 96, "球下方要留出 bottomClearance(移动端底栏)");
});
