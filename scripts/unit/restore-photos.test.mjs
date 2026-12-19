import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspectPhotos } from "../../src/lib/restore-photos.ts";

test("恢复演练对图片去重，区分缺失文件与未检查地址", async t => {
  const localDirectory = await mkdtemp(path.join(tmpdir(), "restore-photos-"));
  t.after(() => rm(localDirectory, { recursive: true, force: true }));
  const dir = "items/2026/12";
  await mkdir(path.join(localDirectory, dir), { recursive: true });
  await writeFile(path.join(localDirectory, dir, "a.jpg"), "sample");
  const imageUrl = "/api/uploads/" + dir + "/a.jpg";
  const report = await inspectPhotos([null, { imageUrl }, { thumbnailUrl: imageUrl }, { imageUrl: imageUrl.replace("a.jpg", "b.jpg") }, { imageUrl: "https://example.org/a.jpg" }], { localDirectory, storageMode: "local" });
  assert.deepEqual(report, { referenced: 3, missing: 1, unchecked: 1 });
});
