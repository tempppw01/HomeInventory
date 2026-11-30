// 图片上传验收(本地存储路径)。
//
// 此前它被列在「已知未覆盖」里,理由是要对象存储配置。但其实**默认存储方式就是本地**
// (IMAGE_STORAGE_MODE 缺省为 local,写进 LOCAL_UPLOAD_DIR)—— 也就是自托管用户的实际路径。
// 这条路径完全可以在 CI 里验:
//   上传 → 真的落盘 → 能读回 → 挂到物品上 → 删除物品时把文件一并清掉。
//
// OSS 相关分支仍需真实对象存储,这里不覆盖(在覆盖地图里写明)。
//
// 用法:PROBE_USER=bgs PROBE_PASS=... node scripts/verify-image-upload.mjs

import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { loginCookie } from "./lib/probe-login.mjs";

const BASE = process.env.BASE_URL || "http://127.0.0.1:3001";
const USER = process.env.PROBE_USER || "bgs";
const PASS = process.env.PROBE_PASS;
if (!PASS) throw new Error("set PROBE_PASS");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  → " + detail}`);
};

const cookie = await loginCookie(BASE, USER, PASS);

// 额度自检:上传限流是「每用户每小时 40 次」(src/app/api/upload/route.ts)。
// 额度用尽时后面的断言全会变成「上传失败」,那是环境状态而不是产品缺陷 —— 明确跳过。
{
  const quotaProbeImage = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer();
  const quotaForm = new FormData();
  quotaForm.append("file", new Blob([quotaProbeImage], { type: "image/png" }), "quota-probe.png");
  const quotaProbe = await fetch(BASE + "/api/upload", { method: "POST", headers: { cookie }, body: quotaForm });
  if (quotaProbe.status === 429) {
    const retryAfter = quotaProbe.headers.get("retry-after") ?? "?";
    const quotaBody = await quotaProbe.json().catch(() => null);
    console.log("跳过:图片上传额度已用尽(每用户每小时 40 次),请 " + retryAfter + " 秒后再跑本套件 —— 这是环境额度,不是产品缺陷");
    console.log("     服务端原话:" + (quotaBody?.error ?? "(无)"));
    process.exit(0);
  }
}

const call = async (method, endpoint, body) => {
  const response = await fetch(BASE + endpoint, {
    method,
    headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: response.status, body: parsed, text };
};

const upload = async (bytes, filename, type) => {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), filename);
  const response = await fetch(`${BASE}/api/upload`, { method: "POST", headers: { cookie }, body: form });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: response.status, body: parsed, text };
};

// ---------- ① 正常上传 ----------
const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#c0392b" } }).png().toBuffer();
const uploaded = await upload(png, "probe.png", "image/png");
check("能上传一张 PNG", uploaded.status === 200, `status=${uploaded.status} ${uploaded.text.slice(0, 120)}`);
check("返回了可访问的图片地址", typeof uploaded.body?.url === "string" && uploaded.body.url.startsWith("/api/uploads/"), `url=${uploaded.body?.url}`);
check("存储方式是本地(local)", uploaded.body?.storageMode === "local" || uploaded.body?.storageMode === "both", `storageMode=${uploaded.body?.storageMode}`);

const url = uploaded.body?.url ?? null;

// ---------- ② 真的落盘 + 能读回(shарp 会统一转成 JPEG) ----------
if (url) {
  const fetched = await fetch(BASE + url, { headers: { cookie } });
  const buffer = Buffer.from(await fetched.arrayBuffer());
  check("图片能读回(200)", fetched.status === 200, `status=${fetched.status}`);
  check("读回的是图片内容", (fetched.headers.get("content-type") ?? "").startsWith("image/") && buffer.length > 0, `type=${fetched.headers.get("content-type")} bytes=${buffer.length}`);

  // 落盘位置:URL 里的对象名对应 LOCAL_UPLOAD_DIR 下的文件
  const localDir = process.env.LOCAL_UPLOAD_DIR;
  if (localDir) {
    const objectName = url.replace("/api/uploads/", "");
    const filePath = path.join(localDir, objectName);
    check("文件确实写进了本地目录", existsSync(filePath), `期望路径=${filePath}`);
  } else {
    console.log("      跳过「文件确实写进了本地目录」:未设置 LOCAL_UPLOAD_DIR,无法定位落盘位置");
  }
}

// ---------- ③ 拒得住的输入 ----------
{
  const tooBig = Buffer.alloc(6 * 1024 * 1024, 1);
  const big = await upload(tooBig, "big.png", "image/png");
  check("超过 5MB 被拒且提示可读", big.status === 400 && /5MB|压缩/.test(big.body?.error ?? ""), `status=${big.status} error=${big.body?.error}`);


  // 以下四种此前都落成 500「服务器暂时开小差了」——用户只会反复重试。
  const corrupt = await upload(Buffer.from("this is definitely not an image"), "broken.jpg", "image/jpeg");
  check("内容是坏的但声明成 jpeg:400 且说「不是有效的图片」", corrupt.status === 400 && /不是有效的图片/.test(corrupt.body?.error ?? ""), `status=${corrupt.status} error=${corrupt.body?.error}`);

  const empty = await upload(Buffer.alloc(0), "empty.jpg", "image/jpeg");
  check("零字节文件:400 而不是 500", empty.status === 400, `status=${empty.status} error=${empty.body?.error}`);

  // 6400 万像素(PNG 压缩后只有几百 KB):超过应用的 4000 万上限。
  // 这一条最要紧 —— 很多手机的高像素模式一拍就超,用户会以为服务坏了。
  const giant = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: "#ffffff" } }).png({ compressionLevel: 9 }).toBuffer();
  const tooManyPixels = await upload(giant, "giant.png", "image/png");
  check("像素超上限:400 且说明「像素太多」并给出上限", tooManyPixels.status === 400 && /像素/.test(tooManyPixels.body?.error ?? "") && /4000 万/.test(tooManyPixels.body?.error ?? ""), `status=${tooManyPixels.status} error=${tooManyPixels.body?.error}`);

  // SVG 是「存储型 XSS」的经典载体:即使声明成图片也不能收。
  const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "evil.svg", "image/svg+xml");
  check("SVG 被拒(不接受向量图,避免存储型 XSS)", svg.status === 400, `status=${svg.status} error=${svg.body?.error}`);
  const wrongType = await upload(Buffer.from("not an image"), "note.txt", "text/plain");
  check("非图片类型被拒且提示可读", wrongType.status === 400 && /JPG|PNG|WebP|GIF/.test(wrongType.body?.error ?? ""), `status=${wrongType.status} error=${wrongType.body?.error}`);
}

// ---------- ④ 挂到物品上,删除物品时把图片一并清掉 ----------
if (url) {
  const created = await call("POST", "/api/items", {
    name: "图片上传验收物品",
    category: "日用",
    type: "DURABLE",
    unit: "个",
    quantity: 1,
    imageUrl: url,
  });
  check("能把图片挂到物品上", created.status === 201 || created.status === 200, `status=${created.status}`);
  const itemId = created.body?.id;

  if (itemId) {
    const readBack = await call("GET", `/api/items/${itemId}`);
    check("物品读回时带着图片地址", readBack.body?.imageUrl === url, `imageUrl=${readBack.body?.imageUrl}`);

    // 删除(软删 → 永久删除),图片应当被清理,不留孤儿文件
    await call("DELETE", `/api/items/${itemId}`, {});
    await call("DELETE", `/api/items/${itemId}`, { permanent: true });
    await new Promise((resolve) => setTimeout(resolve, 600));

    const afterDelete = await fetch(BASE + url, { headers: { cookie } });
    check("删除物品后图片文件被清理(不留孤儿)", afterDelete.status === 404, `status=${afterDelete.status}`);

    // 换图片也要清理旧的:此前只在**永久删除物品**时清理,于是「换一张图」会一直留孤儿 ——
    // 实测同一个物品连换三次图,三张全留在磁盘上(自托管 NAS 上磁盘只涨不降)。
    const secondBytes = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#00ff00" } }).png().toBuffer();
    const second = await upload(secondBytes, "second.png", "image/png");
    check("第二张图上传成功", second.status === 200 && Boolean(second.body?.url), `status=${second.status}`);

    const replaceItem = await call("POST", "/api/items", { name: "图片替换验收物品", category: "日用", type: "CONSUMABLE", unit: "件", quantity: 1, minQuantity: 0, remainingPercent: 100 });
    const replaceId = replaceItem.body?.id ?? null;
    if (replaceId && second.body?.url && url) {
      await call("PATCH", `/api/items/${replaceId}`, { imageUrl: url });
      await call("PATCH", `/api/items/${replaceId}`, { imageUrl: second.body.url });
      const oldFile = await fetch(BASE + url, { headers: { cookie } });
      const newFile = await fetch(BASE + second.body.url, { headers: { cookie } });
      check("换图片时旧文件被清理(旧地址 404)", oldFile.status === 404, `旧地址 status=${oldFile.status}`);
      check("新图片仍可读(200)", newFile.status === 200, `新地址 status=${newFile.status}`);
      await call("DELETE", `/api/items/${replaceId}`, { permanent: true });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const afterDelete2 = await fetch(BASE + second.body.url, { headers: { cookie } });
      check("删除物品后新图片也被清理(404)", afterDelete2.status === 404, `status=${afterDelete2.status}`);
    } else {
      check("换图片时旧文件被清理(旧地址 404)", false, `准备失败:itemId=${replaceId} secondUrl=${second.body?.url ?? null} firstUrl=${url}`);
    }
  }
}

// ---------------------------------------------------------------- 读取边界(把文档里「手工试过 7 种穿越」变成回归)
// 由来:`docs/verification.md` 的「已知未覆盖」里写着「实测 7 种穿越变形都试过:
// 未登录 401;`../../`、`..%2f`、`%2e%2e%2f`、`..%5c`、`....//` 等全部 404;
// 上传目录里非白名单后缀 404;响应带 nosniff」—— 那是手工试的,没有回归守着。
// 这里把它写成断言:**任何一种变形都不许返回 200**,更不能把库文件端出去。
{
  const uploadPath = (suffix) => `${BASE}/api/uploads/${suffix}`;
  // 用编码形式,免得被 URL 解析器在我们这一侧就折叠掉(那样测的就不是服务端了)
  const traversals = [
    "..%2f..%2fdata%2fhome-inventory.db",
    "%2e%2e%2f%2e%2e%2fdata%2fhome-inventory.db",
    "..%5c..%5cdata%5chome-inventory.db",
    "....//....//data/home-inventory.db",
    "..%2f..%2fprisma%2fschema.prisma",
    "%2e%2e/%2e%2e/package.json",
    "..%252f..%252fdata%252fhome-inventory.db",
  ];
  const results101 = [];
  for (const variant of traversals) {
    const response = await fetch(uploadPath(variant), { headers: { cookie } });
    const body = await response.text();
    results101.push({ variant, status: response.status, leaked: /CREATE TABLE|model Item|"name":\s*"home-inventory"|prisma/i.test(body.slice(0, 400)) });
  }
  const served = results101.filter((row) => row.status === 200 || row.leaked);
  check("上传目录的穿越变形一律不返回 200(7 种)", served.length === 0, JSON.stringify(served));

  const unauthenticated = await fetch(uploadPath("anything.png"));
  check("未登录读上传目录是 401", unauthenticated.status === 401, `status=${unauthenticated.status}`);

  // 非白名单后缀:即使是登录账号也得 404(别把 .db / .prisma 这类文件端出去)
  const badExtension = await fetch(uploadPath("home-inventory.db"), { headers: { cookie } });
  check("非白名单后缀 404", badExtension.status === 404, `status=${badExtension.status}`);

  // 正常图片仍然可读,并带 nosniff(否则浏览器可能把内容当别的类型解释)。
  // 这里**自己传一张并挂到一件探针物品上**:模块级那个 `url` 到这一步已经被前面的用例删掉了
  // (第一版就踩了这个坑:断言 404,其实是文件本来就没了);而上传目录的绝对路径是**服务端按自己的
  // 配置解析**的(本机不是 <repo>/data/uploads),脚本不该去猜它 —— 用应用自己的「删物品就清文件」
  // 这条路径收尾,既不留文件也不需要知道目录在哪。
  {
    const bytes = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#123456" } }).png().toBuffer();
    const fresh = await upload(bytes, "boundary.png", "image/png");
    const freshUrl = typeof fresh.body?.url === "string" ? `${BASE}${fresh.body.url}` : null;
    check("(前置)为边界检查传了一张图", Boolean(freshUrl), `status=${fresh.status}`);
    if (freshUrl) {
      const ok = await fetch(freshUrl, { headers: { cookie } });
      check("正常图片可读(200)", ok.status === 200, `status=${ok.status} ${freshUrl.slice(0, 80)}`);
      check("图片响应带 X-Content-Type-Options: nosniff", (ok.headers.get("x-content-type-options") || "") === "nosniff", `实际=${ok.headers.get("x-content-type-options")}`);

      const probeItem = await call("POST", "/api/items", { name: "图片边界探针", category: "日用", type: "DURABLE", unit: "件", quantity: 1, minQuantity: 0, remainingPercent: 100 });
      const probeId = probeItem.body?.id ?? null;
      if (probeId) {
        await call("PATCH", `/api/items/${probeId}`, { imageUrl: fresh.body.url });
        await call("DELETE", `/api/items/${probeId}`, { permanent: true });
        const gone = await fetch(freshUrl, { headers: { cookie } });
        check("边界检查用的图片随物品删除被清理", gone.status === 404, `status=${gone.status}`);
      } else {
        check("(前置)边界检查的探针物品建好了", false, JSON.stringify(probeItem.body).slice(0, 120));
      }
    }
  }
}

// ---------------------------------------------------------------- 对象存储(OSS)配了但连不上时
// 由来:`docs/verification.md` 把「对象存储上传」记为未覆盖(需要真实 OSS)。**成功路径**确实需要真实存储,
// 但**失败路径**完全可以在这里验,而且它更要紧:配错/连不上时不能谎报成功、不能在本地留下孤儿文件。
// 做法:用管理员接口把存储方式改成 `both`(先写本地、再传 OSS),把 endpoint 指向一个没人监听的端口,
// 然后上传 —— 然后看三件事:① 返回错误而不是成功;② 本地不留孤儿(`both` 不写入一半就撒手);
// ③ 改回 local 后一切恢复正常(不把探针实例搞坏)。
{
  const settingsOf = async () => {
    const response = await fetch(`${BASE}/api/settings/oss`, { headers: { cookie } });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: response.status, body };
  };
  const patchSettings = async (payload) => {
    const response = await fetch(`${BASE}/api/settings/oss`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(payload) });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: response.status, body };
  };
  // 本地目录要问服务端要,别自己猜(此前猜过一次,猜错了)
  const countLocalFiles = async (dir) => {
    const { readdir, stat } = await import("node:fs/promises");
    const walk = async (current) => {
      let total = 0;
      for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
        const next = path.join(current, entry.name);
        if (entry.isDirectory()) total += await walk(next);
        else if ((await stat(next).catch(() => null))?.isFile()) total += 1;
      }
      return total;
    };
    return walk(dir);
  };

  const original = await settingsOf();
  const managedByEnv = Boolean(original.body?.managedByEnvironment);
  check("(前置)能读到图片存储设置", original.status === 200 && Boolean(original.body), JSON.stringify(original.body).slice(0, 120));
  if (original.status !== 200 || managedByEnv) {
    check("OSS 失败路径检查已跳过(存储方式由环境变量管理,改不动)", false, `managedByEnvironment=${managedByEnv}`);
  } else {
    const localDir = String(original.body.localDirectory || "");
    const filesBefore = localDir ? await countLocalFiles(localDir) : -1;
    try {
      const switched = await patchSettings({
        storageMode: "both",
        localDirectory: localDir,
        region: "oss-cn-hangzhou",
        endpoint: "http://127.0.0.1:9", // 保证连不上(没人监听)
        bucket: "probe-bucket",
        directory: "home-inventory",
        accessKeyId: "probe-key",
        accessKeySecret: "probe-secret",
      });
      check("(前置)能把存储方式切成 both + 一个连不上的 endpoint", switched.status === 200, `status=${switched.status} ${JSON.stringify(switched.body).slice(0, 120)}`);

      if (switched.status === 200) {
        const bytes = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#654321" } }).png().toBuffer();
        const failedUpload = await upload(bytes, "oss-unreachable.png", "image/png");
        check("OSS 连不上时上传返回错误,而不是谎报成功", failedUpload.status >= 400 && !failedUpload.body?.url, `status=${failedUpload.status} ${failedUpload.text.slice(0, 140)}`);
        check("错误信息不是内部堆栈(给出的是能看懂的话)", !/at .*\(.*:\d+:\d+\)|Error:.*\n\s+at /.test(failedUpload.text), failedUpload.text.slice(0, 140));
        const filesAfter = await countLocalFiles(localDir);
        check("both 模式传 OSS 失败时,本地不会留下写了一半的孤儿文件", filesAfter === filesBefore, `之前 ${filesBefore} 个 → 之后 ${filesAfter} 个`);
      }
    } finally {
      // 一定要还原:探针实例不该被套件改成 OSS 模式
      const restored = await patchSettings({
        storageMode: "local",
        localDirectory: localDir || original.body.localDirectory || "/app/data/uploads",
        region: original.body.region || "",
        endpoint: original.body.endpoint || "",
        bucket: original.body.bucket || "",
        directory: original.body.directory || "home-inventory",
        accessKeyId: original.body.accessKeyId || "",
        publicBaseUrl: original.body.publicBaseUrl || "",
      });
      check("存储方式已还原为 local(不把探针实例留在 OSS 模式)", restored.status === 200, `status=${restored.status}`);
      const bytes = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#0f172a" } }).png().toBuffer();
      const normal = await upload(bytes, "after-restore.png", "image/png");
      check("还原后上传恢复正常", normal.status === 200 && typeof normal.body?.url === "string", `status=${normal.status} ${normal.text.slice(0, 120)}`);
      // 这张也别留在磁盘上:挂到一件探针物品上,再删物品 —— 用应用自己的清理路径收尾
      const probe = await call("POST", "/api/items", { name: "OSS 还原探针", category: "日用", type: "DURABLE", unit: "件", quantity: 1, minQuantity: 0, remainingPercent: 100 });
      const probeId = probe.body?.id ?? null;
      if (probeId && normal.body?.url) {
        await call("PATCH", `/api/items/${probeId}`, { imageUrl: normal.body.url });
        await call("DELETE", `/api/items/${probeId}`, { permanent: true });
        const gone = await fetch(`${BASE}${normal.body.url}`, { headers: { cookie } });
        check("还原后上传的探针图已随物品删除清理掉(不留文件)", gone.status === 404, `status=${gone.status}`);
      } else {
        check("(前置)还原后的探针物品建好了", false, JSON.stringify(probe.body).slice(0, 120));
      }
    }
  }
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) for (const entry of failed) console.log(`[${entry.name}] ${entry.detail}`);
process.exit(failed.length ? 1 : 0);