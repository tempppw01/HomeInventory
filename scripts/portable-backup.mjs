// Run with the same DATABASE_URL and LOCAL_UPLOAD_DIR as the service.
import { PrismaClient } from "@prisma/client";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, createHash } from "node:crypto";
import { readFile, mkdir, writeFile, realpath } from "node:fs/promises";
import { resolve, dirname, sep } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildBackupPayload } from "../src/lib/backup-payload.ts";

const [action, file, target] = process.argv.slice(2);
const password = process.env.GUIWU_ARCHIVE_PASSWORD;
if (!password || password.length < 12) throw Error("请通过 GUIWU_ARCHIVE_PASSWORD 提供至少 12 位的独立迁移密码");
if (!file || !["pack", "verify", "unpack"].includes(action)) throw Error("pack | verify | unpack 文件路径 [全新输出目录]");
const magic = Buffer.from("GUIWU001");
const derive = salt => scryptSync(password, salt, 32, { N: 65536, maxmem: 128 * 1024 * 1024 });
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const relative = url => {
  const name = url.slice("/api/uploads/".length);
  if (!/^items[/][0-9]{4}[/][0-9]{2}[/][a-z0-9_-]+[.](jpg|jpeg|webp|gif|png)$/i.test(name)) throw Error("存在旧格式图片路径，请单独备份上传目录");
  return name;
};
const localImages = data => [...new Set([...data.items.map(x => x.imageUrl), ...data.locations.map(x => x.thumbnailUrl)].filter(url => url?.startsWith("/api/uploads/")).map(relative))];
if (action === "pack") {
  if (!process.env.DATABASE_URL || !process.env.LOCAL_UPLOAD_DIR) throw Error("请指定 DATABASE_URL 和 LOCAL_UPLOAD_DIR");
  const db = new PrismaClient();
  try {
    const data = await db.$transaction(tx => buildBackupPayload(tx), {timeout:120000});
    const images = {};
    for (const name of localImages(data)) {
      const root = await realpath(process.env.LOCAL_UPLOAD_DIR);
      const path = await realpath(resolve(root, name));
      if (!path.startsWith(root + sep)) throw Error("图片不在上传目录内");
      const bytes = await readFile(path);
      images[name] = {sha256:hash(bytes), content:bytes.toString("base64")};
    }
    const salt = randomBytes(16), iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", derive(salt), iv);
    const bytes = cipher.update(gzipSync(JSON.stringify({data,images})));
    const end = cipher.final();
    await writeFile(file,Buffer.concat([magic,salt,iv,cipher.getAuthTag(),bytes,end]),{flag:"wx",mode:0o600});
    console.log("已加密保存", data.items.length, "件物品",Object.keys(images).length,"张本地照片");
  } finally { await db.$disconnect(); }
} else {
  const input = await readFile(file);
  if (!input.subarray(0,8).equals(magic)) throw Error("格式不匹配");
  const cipher = createDecipheriv("aes-256-gcm",derive(input.subarray(8,24)),input.subarray(24,36));
  cipher.setAuthTag(input.subarray(36,52));
  const { data, images } = JSON.parse(gunzipSync(Buffer.concat([cipher.update(input.subarray(52)),cipher.final()])).toString());
  const names = localImages(data);
  for (const name of names) if (hash(Buffer.from(images[name].content,"base64")) !== images[name].sha256) throw Error("图片校验失败");
  if (action === "unpack") {
    if (!target) throw Error("请指定新的输出目录");
    await mkdir(target,{mode:0o700});
    for (const name of names) {
      const path = resolve(target,"uploads",name);
      await mkdir(dirname(path),{recursive:true});
      await writeFile(path,Buffer.from(images[name].content,"base64"),{flag:"wx"});
    }
    await writeFile(resolve(target,"backup.json"),JSON.stringify(data),{flag:"wx",mode:0o600});
  }
  console.log("校验通过",data.items.length,"件物品",names.length,"张本地照片");
}
