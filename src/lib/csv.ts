// CSV 序列化 —— 导出侧的统一实现。
//
// 之前物品页的导出逻辑写在组件里,盘点结果也要导出,再复制一遍就成了第三份。
// 这里只做「表头 + 行 → 文本」这一件事,顺便把转义规则固定下来:
// 含逗号、引号、换行或首尾空白的单元格一律用双引号包裹,内部引号翻倍。

export type CsvCell = string | number | null | undefined;

/**
 * 会被表格软件当成公式开头的字符(`= + @`,以及后面跟的不是纯数字的 `-`)。
 *
 * 由来:导出给用户的是**要拿 Excel / WPS 打开**的文件,而物品名、备注、空间名都是用户自己
 * (或从别处导入)的文本 —— 名字写成 `=1+1`、`=HYPERLINK(...)` 时,Excel 会把它当公式执行,
 * 而不是当文本显示。这类「CSV 注入」在共享的备份文件里尤其危险:打开别人给的导出文件
 * 就可能在自家机器上跑一条公式。所以导出时给这类值加一个 `'` 前缀(表格软件把它读成
 * 「后面是文本」),导入时再对称地去掉(见 restoreSpreadsheetCell)——
 * 这样「导出→导入」的往返仍然逐字一致。
 */
const FORMULA_START = /^[=+@]/;
const NEGATIVE_NUMBER = /^-\d+(?:\.\d+)?$/;

function looksLikeFormula(text: string): boolean {
  if (FORMULA_START.test(text)) return true;
  return text.startsWith("-") && !NEGATIVE_NUMBER.test(text);
}

/** 导出侧:中和公式开头。非文本(数字)不受影响。 */
export function neutralizeSpreadsheetCell(text: string): string {
  return looksLikeFormula(text) ? `'${text}` : text;
}

/** 导入侧:去掉导出时加的那个 `'` 前缀(只撤销我们自己加的那种)。 */
export function restoreSpreadsheetCell(text: string): string {
  return text.startsWith("'") && looksLikeFormula(text.slice(1)) ? text.slice(1) : text;
}

function escapeCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  const text = neutralizeSpreadsheetCell(String(value));
  const needsQuotes = /[",\r\n]/.test(text) || text !== text.trim();
  return needsQuotes ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvStringify(header: readonly string[], rows: ReadonlyArray<readonly CsvCell[]>, eol = "\r\n"): string {
  const lines = [header.map(escapeCell).join(",")];
  for (const row of rows) lines.push(row.map(escapeCell).join(","));
  return lines.join(eol);
}

/** Excel 打开中文 CSV 需要 BOM,否则会乱码。 */
export function withBom(text: string): string {
  return `\uFEFF${text}`;
}

/** 从原始 CSV 文本里数行数(不含表头),仅用于自检/日志。 */
export function countCsvRows(text: string): number {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  return Math.max(0, lines.length - 1);
}