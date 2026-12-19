import { localDateString } from "@/lib/local-date";
import { restoreSpreadsheetCell } from "@/lib/csv";
import { validTradeCode } from "@/lib/lifecycle";
// CSV 导入 —— 让「导出 CSV」的文件能重新导回来。
//
// 之前物品页能导出 CSV,但导入只接受应用自己生成的 JSON,导出的表格改完再传回来会失败。
// 这里把 CSV 解析与列名映射做成纯函数,便于单测,也方便以后支持更多列。
// 只做「解析 + 映射」:校验与写库仍由 /api/items/import 负责,避免两套规则。
// 「存放位置」列只输出 locationName,由接口按名字匹配(不存在时可创建),前端不碰数据库。

export type CsvIssue = { row: number; error: string };

/** 表头别名:既认中文(与导出 CSV 一致),也认常见英文写法。 */
const HEADER_ALIASES: Record<string, string> = {
  名称: "name",
  物品名称: "name",
  name: "name",
  数量: "quantity",
  quantity: "quantity",
  单位: "unit",
  unit: "unit",
  分类: "category",
  category: "category",
  类型: "type",
  type: "type",
  剩余量: "remainingPercent",
  "剩余量(%)": "remainingPercent",
  remainingpercent: "remainingPercent",
  购入日期: "purchaseDate",
  购买日期: "purchaseDate",
  purchasedate: "purchaseDate",
  到期日期: "expiryDate",
  有效期: "expiryDate",
  expirydate: "expiryDate",
  单价: "price",
  price: "price",
  备注: "notes",
  notes: "notes",
  存放位置: "locationName",
  位置: "locationName",
  location: "locationName",
  locationname: "locationName",
  最低库存: "minQuantity",
  minquantity: "minQuantity",
  条码: "barcode", 商品条码: "barcode", barcode: "barcode",
  批号: "lotNumber", 生产批号: "lotNumber", lotnumber: "lotNumber",
  开封日: "openedOn", 开封日期: "openedOn", openedon: "openedOn",
  开封后天数: "openDays", 开封后期限: "openDays", opendays: "openDays",
  序列号: "serialNumber", serialnumber: "serialNumber",
  保修截止: "warrantyUntil", warrantyuntil: "warrantyUntil",
  借出给: "loanedTo", 借用人: "loanedTo", loanedto: "loanedTo",
  计划归还: "returnOn", 约定归还: "returnOn", returnon: "returnOn",
};

/** 逐字符解析,支持引号包裹、引号转义、字段内换行、CRLF 与 UTF-8 BOM。 */
export function parseCsv(text: string): string[][] {
  return parseCsvDetailed(text).rows;
}

/**
 * 解析并**如实报告「引号没闭合」**。
 *
 * 由来(2026-11-30 实测代码):原先只有 parseCsv,遇到没闭合的引号(手改表格时最常见的一类错误)
 * 会一路当成「还在引号里」吞到文件末尾 —— 于是最后一行被静默拼成一条古怪的记录并导入,
 * 用户看到的是「已导入 N 件」,而某件物品的名称/备注已经和原文件不一样了。
 * 与项目里「填了但看不懂的值不许静默丢掉」是同一条口径:说清楚哪一行开始坏了,并丢掉那一条。
 */
export function parseCsvDetailed(text: string): { rows: string[][]; unterminatedQuoteFrom: number | null } {
  const cleaned = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  // 引号开始那一行(1 起),用于告诉用户「从第几行开始坏了」
  let quoteStartRow: number | null = null;

  for (let index = 0; index < cleaned.length; index += 1) {
    const char = cleaned[index];
    if (quoted) {
      if (char === '"') {
        if (cleaned[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; quoteStartRow = null; }
      } else field += char;
      continue;
    }
    if (char === '"') { quoted = true; quoteStartRow = rows.length + 1; continue; }
    if (char === ",") { row.push(field); field = ""; continue; }
    if (char === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (char === "\r") continue;
    field += char;
  }
  const unterminatedQuoteFrom = quoted ? (quoteStartRow ?? rows.length + 1) : null;
  // 引号没闭合时,末尾这条是「把后面所有内容都吞进去」的产物 —— 不收进结果,交给调用方报错。
  if (!quoted && (field.length || row.length)) { row.push(field); rows.push(row); }

  // 丢掉完全空白的行(表格软件常在末尾留空行)
  return { rows: rows.filter((entry) => entry.some((cell) => cell.trim() !== "")), unterminatedQuoteFrom };
}

function toNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed.replace(/[¥￥,]/g, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 剩余量:允许用户写「80%」(导出只有数字,但手填时 % 很自然)。 */
function toPercent(value: string): number | undefined {
  const trimmed = value.trim().replace(/[%％]$/, "");
  return toNumber(trimmed);
}

/** 这些列「填了就得看懂」:看不懂要报出来并跳过那一行,不能静默当成没填。 */
const TYPED_COLUMNS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "quantity", label: "数量" },
  { key: "minQuantity", label: "最低库存" },
  { key: "remainingPercent", label: "剩余量" },
  { key: "price", label: "单价" },
  { key: "purchaseDate", label: "购入日期" },
  { key: "expiryDate", label: "到期日期" },
  { key: "openedOn", label: "开封日期" },
  { key: "warrantyUntil", label: "保修截止" },
  { key: "returnOn", label: "计划归还" },
  { key: "openDays", label: "开封后天数" },
  { key: "barcode", label: "商品条码" },
];

function toDate(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // 常见写法 2026/11/21、2026-11-21、2026.11.21 统一成 ISO 日期
  const match = trimmed.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    // 格式对但日子不存在(2026-02-30 / 2026-13-05)必须**在这里**就判掉:
    // 否则这一行会被原样发给接口,由服务端回一句「这个日期不存在」——
    // 而导入侧的口径是「填了但看不懂,报出列名与原文并跳过这一行」,让用户改完再导。
    const date = new Date(year, month - 1, day);
    const real = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
    if (!real) return undefined;
    return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? undefined : localDateString(parsed);
}

function toType(value: string): "CONSUMABLE" | "DURABLE" | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/消耗|consum/i.test(trimmed)) return "CONSUMABLE";
  if (/耐用|durab/i.test(trimmed)) return "DURABLE";
  return undefined;
}

export type CsvItemRow = Record<string, unknown> & { name: string };

/**
 * 把 CSV 行映射成导入接口能吃的对象。
 * 缺名称、行数超限都记进 issues,而不是静默丢弃 —— 用户需要知道哪一行没导进去。
 */
export function csvToItems(text: string, limit = 1000): { items: CsvItemRow[]; issues: CsvIssue[] } {
  const { rows, unterminatedQuoteFrom } = parseCsvDetailed(text);
  if (!rows.length) {
    // 全是「没闭合的引号」时,rows 会是空的 —— 这时最该说的是引号问题,而不是「文件里没有内容」。
    return { items: [], issues: [{ row: unterminatedQuoteFrom ?? 0, error: unterminatedQuoteFrom ? `第 ${unterminatedQuoteFrom} 行的引号没有闭合,文件从这里往后都读不准:请在表格软件里重新导出一次` : "文件里没有内容" }] };
  }

  const headerRow = rows[0];
  const columns = headerRow.map((cell) => HEADER_ALIASES[cell.trim().toLowerCase()] ?? HEADER_ALIASES[cell.trim()] ?? "");
  if (!columns.includes("name")) {
    return { items: [], issues: [{ row: 1, error: "缺少「名称」列,请使用「导出当前筛选为 CSV」生成的文件" }] };
  }

  const items: CsvItemRow[] = [];
  const issues: CsvIssue[] = [];
  // 引号没闭合:末尾那条已经被解析器丢掉,这里如实说出来(否则用户只看到「已导入 N 件」)。
  if (unterminatedQuoteFrom) {
    issues.push({ row: unterminatedQuoteFrom, error: `第 ${unterminatedQuoteFrom} 行的引号没有闭合,这一行已跳过:请在表格软件里检查引号后重新导出` });
  }

  for (let index = 1; index < rows.length; index += 1) {
    if (items.length >= limit) {
      issues.push({ row: index + 1, error: `一次最多导入 ${limit} 行,后面的已跳过` });
      break;
    }
    const cells = rows[index];
    // 列数对不上几乎只有一种原因:某个字段里的逗号没加引号(例如 1,234.50),整行因此往右错位。
    // 错位后每一列都还是「看起来合理」的值,静默导入就是错数据 —— 报出来并跳过这一行。
    if (cells.length !== columns.length) {
      const diff = cells.length - columns.length;
      issues.push({
        row: index + 1,
        error: diff > 0
          ? `这一行比表头多 ${diff} 列(常见原因:字段里的逗号没加引号,如 1,234.50)`
          : `这一行比表头少 ${-diff} 列(可能有字段是空的但少了逗号)`,
      });
      continue;
    }
    const record: Record<string, string> = {};
    columns.forEach((key, columnIndex) => {
      // 去掉导出时为「防止表格软件当公式执行」加的 ' 前缀(见 lib/csv 的 neutralizeSpreadsheetCell);
      // 只撤销我们自己加的那种,用户真写了 ' 的值不受影响。
      if (key) record[key] = restoreSpreadsheetCell((cells[columnIndex] ?? "").trim());
    });

    const name = record.name ?? "";
    if (!name) { issues.push({ row: index + 1, error: "缺少名称" }); continue; }

    // 「填了但看不懂」不许静默丢掉:此前 数量=下周 / 到期日期=下个月 会被当成「没填」,
    // 那一行照样导入、汇总还说「已导入 N 件物品」,而数量/日期根本没进去(2026-11-29 实测)。
    // 现在逐列检查,看不懂就报出列名与原文并跳过这一行 —— 让用户改完再导,而不是拿到半对的数据。
    const unreadable = TYPED_COLUMNS.find(({ key }) => {
      const raw = record[key];
      if (!raw) return false;
      if (key === "barcode") return !validTradeCode(raw);
      if (key === "openDays") return !Number.isInteger(Number(raw)) || Number(raw) < 1 || Number(raw) > 3650;
      const parsed = key === "remainingPercent"
        ? toPercent(raw)
        : (["purchaseDate", "expiryDate", "openedOn", "warrantyUntil", "returnOn"].includes(key) ? toDate(raw) : toNumber(raw));
      return parsed === undefined;
    });
    if (unreadable) {
      issues.push({ row: index + 1, error: `「${unreadable.label}」看不懂:${(record[unreadable.key] ?? "").slice(0, 20)}` });
      continue;
    }

    const quantity = toNumber(record.quantity ?? "");
    const minQuantity = toNumber(record.minQuantity ?? "");
    const remainingPercent = toPercent(record.remainingPercent ?? "");
    const price = toNumber(record.price ?? "");
    const purchaseDate = toDate(record.purchaseDate ?? "");
    const expiryDate = toDate(record.expiryDate ?? "");
    const type = toType(record.type ?? "");

    items.push({
      name,
      ...(record.category ? { category: record.category } : {}),
      ...(type ? { type } : {}),
      ...(quantity !== undefined ? { quantity } : {}),
      ...(minQuantity !== undefined ? { minQuantity } : {}),
      ...(remainingPercent !== undefined ? { remainingPercent } : {}),
      ...(record.unit ? { unit: record.unit } : {}),
      ...(price !== undefined ? { price } : {}),
      ...(purchaseDate ? { purchaseDate } : {}),
      ...(expiryDate ? { expiryDate } : {}),
      ...(record.barcode ? { barcode: record.barcode } : {}),
      ...(record.lotNumber ? { lotNumber: record.lotNumber } : {}),
      ...(record.openedOn ? { openedOn: toDate(record.openedOn) } : {}),
      ...(record.openDays ? { openDays: Number(record.openDays) } : {}),
      ...(record.serialNumber ? { serialNumber: record.serialNumber } : {}),
      ...(record.warrantyUntil ? { warrantyUntil: toDate(record.warrantyUntil) } : {}),
      ...(record.loanedTo ? { loanedTo: record.loanedTo } : {}),
      ...(record.returnOn ? { returnOn: toDate(record.returnOn) } : {}),
      ...(record.notes ? { notes: record.notes } : {}),
      ...(record.locationName ? { locationName: record.locationName } : {}),
    });
  }

  return { items, issues };
}

/** 导入结果的一句话总结:成功多少、跳过多少(附前几条原因)。 */
export function importResultText(
  imported: number,
  remoteErrors: CsvIssue[] | undefined,
  localIssues: CsvIssue[] = [],
  createdLocations: string[] = [],
): string {
  const issues = [...localIssues, ...(remoteErrors ?? [])];
  if (!imported && !issues.length) return "没有可导入的内容";
  const base = imported ? `已导入 ${imported} 件物品` : "没有导入任何物品";
  if (!issues.length) {
    return createdLocations.length ? `${base};新建空间 ${createdLocations.length} 个(${createdLocations.slice(0, 3).join("、")}${createdLocations.length > 3 ? " 等" : ""})` : base;
  }
  const first = issues[0];
  const more = issues.length > 1 ? ` 等 ${issues.length} 处` : "";
  const skipped = `跳过 ${issues.length} 处(第 ${first.row} 行:${first.error})${more}`;
  const locations = createdLocations.length ? `;新建空间 ${createdLocations.length} 个(${createdLocations.slice(0, 3).join("、")}${createdLocations.length > 3 ? " 等" : ""})` : "";
  return `${base};${skipped}${locations}`;
}
