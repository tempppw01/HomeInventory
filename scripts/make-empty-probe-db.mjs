// 造一个**真正空的**探针库(没有任何账号、物品),给「必须在空库上跑」的套件用。
//
// 由来(2026-11-30 实测):仓库里有个 `data/probe-empty-ui.db`,名字听着是空库,
// 实际里面有 3 个账号(leadcheck / viewcheck / rcvlead)——于是 `verify-shopping-list-ui`
// 这类「要跑在空库实例上」的套件在本机**哪儿都跑不了**,一跑就红,红的原因是环境而不是产品。
// 与其手动清库,不如有个可复现的入口:
//
//   node scripts/make-empty-probe-db.mjs                # 默认 data/probe-empty-fresh.db
//   node scripts/make-empty-probe-db.mjs data/x.db      # 指定路径
//
// 然后这样起实例(端口随便挑一个没被占用的):
//   DATABASE_URL="file:../data/probe-empty-fresh.db" npm run start -- --hostname 127.0.0.1 --port 3008
// 再把 BASE_URL 指过去跑套件:
//   BASE_URL=http://127.0.0.1:3008 node scripts/verify-shopping-list-ui.mjs
//
// 注意:探针库放在 data/ 下,和正式库同一目录但**不是同一个文件**,不会动到你的数据。

import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

const target = process.argv[2] ?? "data/probe-empty-fresh.db";
const absolute = path.resolve(target);

if (existsSync(absolute)) {
  // 不覆盖已存在的文件:它可能正是别人手里那个「已经播种好的」探针库。
  rmSync(absolute);
  console.log(`已删除旧的 ${target}(每次都要从零开始,免得残留账号把「空库」套件带偏)`);
}

// 用 schema 建表:prisma db push 会按 DATABASE_URL 指向的文件建库并同步表结构。
// 直接调本地 CLI(node_modules/prisma/build/index.js)而不是 `npx`:
// Windows 下 npx 是 npx.cmd,spawnSync 直接找 "npx" 会 ENOENT(实测)。
const prismaCli = path.resolve("node_modules/prisma/build/index.js");
if (!existsSync(prismaCli)) throw new Error(`找不到本地 prisma CLI:${prismaCli}(先在项目根目录跑一次 npm install)`);
execFileSync(process.execPath, [prismaCli, "db", "push", "--schema", "prisma/schema.prisma", "--skip-generate"], {
  stdio: "inherit",
  env: {
    ...process.env,
    DATABASE_URL: `file:${path.relative(path.resolve("prisma"), absolute).split(path.sep).join("/")}`,
  },
});

console.log(`\n空库已就绪:${target}`);
console.log("起实例(记得换一个没被占用的端口):");
console.log(`  DATABASE_URL="file:../${target.replace(/\\/g, "/")}" npm run start -- --hostname 127.0.0.1 --port 3008`);
