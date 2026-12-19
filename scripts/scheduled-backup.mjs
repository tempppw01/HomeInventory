// Run once per scheduler invocation. Publish only after independently reading the archive.
import { spawnSync } from "node:child_process";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";

const { DATABASE_URL, LOCAL_UPLOAD_DIR, BACKUP_DIR } = process.env;
if (!DATABASE_URL || !LOCAL_UPLOAD_DIR || !process.argv[2]) throw Error("请设置数据库、上传目录并指定独立归档目录");
const out = resolve(process.argv[2]);
const db = createHash("sha256").update(DATABASE_URL).digest("hex").slice(0, 6);
const status = BACKUP_DIR || join(LOCAL_UPLOAD_DIR, "backups");
const stamp = new Date().toISOString().replaceAll(":", "-");
const file = join(out, ["home", db, stamp, randomUUID()].join("-") + ".gw");
await mkdir(out, { recursive: true, mode: 0o700 });
const script = fileURLToPath(new URL("./portable-backup.mjs", import.meta.url));
for (const action of ["pack", "verify"]) {
  const run = spawnSync(process.execPath, [script, action, file + ".partial"], { stdio: "inherit" });
  if (run.status !== 0) throw run.error || Error(action + " 未完成，未更新成功时间");
}
await rename(file + ".partial", file);
await mkdir(status, { recursive: true, mode: 0o700 });
const latest = join(status, "archive-" + db + ".txt");
const temp = latest + "." + randomUUID();
await writeFile(temp, new Date().toISOString(), { flag: "wx", mode: 0o600 });
await rename(temp, latest);
console.log("迁移包校验成功", file);
