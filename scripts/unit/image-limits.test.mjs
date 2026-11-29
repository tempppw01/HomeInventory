// 图片解码失败的翻译单测:
//   npm run test:unit
//
// 由来(实测):损坏内容 / 零字节 / 像素超上限,三种情况此前都落成
// 500「服务器暂时开小差了」—— 用户只会反复重试。尤其像素超上限:
// 应用的上限是 4000 万像素,而很多手机的高像素模式一拍就超。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, IMAGE_COMPRESSION_STEPS, compressionStep, sharpFailureMessage } from "../../src/lib/image-limits.ts";

test("像素超上限:说的是「像素太多」并给出上限,还点出手机高像素模式这个常见原因", () => {
  const message = sharpFailureMessage(new Error("Input image exceeds pixel limit"));
  assert.ok(message, "应该给出一条中文");
  assert.match(message, /像素/);
  assert.match(message, /4000 万/);
  assert.match(message, /手机/);
});

test("损坏 / 格式不认识:让用户换一张图,而不是让他等一会儿重试", () => {
  for (const raw of ["Input buffer contains unsupported image format", "premature end of file", "corrupt data"]) {
    const message = sharpFailureMessage(new Error(raw));
    assert.ok(message, `「${raw}」应该被翻译`);
    assert.match(message, /不是有效的图片/);
    assert.doesNotMatch(message, /稍后重试/);
  }
});

test("不认识的错误返回 null(交给通用处理,不假装什么都知道)", () => {
  assert.equal(sharpFailureMessage(new Error("ENOSPC: no space left on device")), null);
  assert.equal(sharpFailureMessage(new Error("boom")), null);
});

test("上限常量只有一处:5MB / 4000 万像素", () => {
  assert.equal(MAX_IMAGE_BYTES, 5 * 1024 * 1024);
  assert.equal(MAX_IMAGE_PIXELS, 40_000_000);
});

// ---- 客户端压缩:压完仍超上限就再降一档(2026-11-30)-----------------------------------
//
// 由来:物品弹窗允许选 20MB 的图,服务端上限却是 5MB,而中间的 compressImage
// 只压一次(1800px / JPEG 0.82)就交给上传 —— 细节多的照片压完仍可能超 5MB,
// 用户选完图、等上传,最后被服务端拒掉。

test("服务端上限只有一份:客户端不再各写一个 5MB", () => {
  const shared = readFileSync("src/components/shared.tsx", "utf8");
  assert.match(shared, /from "@\/lib\/image-limits"/, "shared.tsx 应引用共享上限");
  assert.doesNotMatch(shared, /5 \* 1024 \* 1024/, "不该再硬编码 5MB");
  assert.match(shared, /IMAGE_COMPRESSION_STEPS/, "压缩要按档位重试,而不是压一次就交出去");
  const upload = readFileSync("src/app/api/upload/route.ts", "utf8");
  assert.match(upload, /MAX_IMAGE_BYTES/, "上传路由也应引用同一个常量");
});

test("压缩档位逐级变松:尺寸和画质都不回升", () => {
  assert.ok(IMAGE_COMPRESSION_STEPS.length >= 2, "至少要有「压一次不够」的余地");
  const first = compressionStep(0);
  assert.deepEqual(first, { maxSide: 1800, quality: 0.82 }, "第一档保持既有行为");
  for (let index = 1; index < IMAGE_COMPRESSION_STEPS.length; index += 1) {
    const previous = compressionStep(index - 1);
    const current = compressionStep(index);
    assert.ok(current.maxSide <= previous.maxSide, `第 ${index} 档的尺寸不该比上一档大`);
    assert.ok(current.quality <= previous.quality, `第 ${index} 档的画质不该比上一档高`);
  }
  // 超出档位表时停在最后一档,不越界、不返回 undefined
  assert.deepEqual(compressionStep(99), IMAGE_COMPRESSION_STEPS.at(-1));
  assert.deepEqual(compressionStep(-3), IMAGE_COMPRESSION_STEPS[0]);
  assert.deepEqual(compressionStep(1.7), IMAGE_COMPRESSION_STEPS[1]);
});
