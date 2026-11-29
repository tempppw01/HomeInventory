import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { apiError } from "@/lib/api";
import { requireUser } from "@/lib/account-auth";
import { aiFetch, chatCompletionsUrl, getAiConfig } from "@/lib/ai";
import { rateLimit } from "@/lib/rate-limit";
import { restockForecast } from "@/lib/item-forecast";
import { EXPIRING_URGENT_DAYS, isExpiringSoonDays, daysUntilLocalDay } from "@/lib/expiry-status";

/**
 * 概览页的「AI 本周建议」。
 *
 * 这里刻意做成 GET:前端只要打开概览就会自动拉一次,用户不需要点任何按钮。
 * 生成成本不低,所以用内存缓存(默认 10 分钟)+ 数据指纹:库存没变化就直接返回上次结果。
 */

export const dynamic = "force-dynamic";

const querySchema = z.object({ force: z.coerce.boolean().optional() });

type Insight = {
  title: string;
  detail: string;
  /** 模型给的动作短语(仅展示用,不参与逻辑) */
  action?: string;
  /** 绑定到具体物品:让建议可以直接执行,而不是只读一句话 */
  itemId?: string;
  itemName?: string;
  /** restock=加入采购清单 / open=查看这件 */
  kind?: "restock" | "open";
};
type Payload = { headline: string; insights: Insight[]; generatedAt: string; model: string; cached: boolean };

// 单进程内的简易缓存(Next standalone 常驻进程,够用;多副本部署时各实例各自缓存也安全)。
const cache = new Map<string, { fingerprint: string; payload: Payload; at: number }>();
const TTL_MS = 10 * 60 * 1000;

function fingerprintOf(items: Array<{ id: string; quantity: number; expiryDate: Date | null; updatedAt: Date }>) {
  return items
    .map((item) => `${item.id}:${item.quantity}:${item.expiryDate?.toISOString() ?? ""}:${item.updatedAt.toISOString()}`)
    .sort()
    .join("|");
}

function parseInsights(raw: string): { headline: string; insights: Insight[] } | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as { headline?: unknown; insights?: unknown };
    const insights = Array.isArray(parsed.insights)
      ? parsed.insights
          .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
          .map((entry) => ({
            title: String(entry.title ?? "").slice(0, 40),
            detail: String(entry.detail ?? "").slice(0, 120),
            action: entry.action ? String(entry.action).slice(0, 20) : undefined,
            itemName: typeof entry.itemName === "string" ? entry.itemName.slice(0, 100) : undefined,
          }))
          .filter((entry) => entry.title && entry.detail)
          .slice(0, 3)
      : [];
    if (!insights.length) return null;
    return { headline: String(parsed.headline ?? "这周可以这样安排").slice(0, 40), insights };
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const config = await getAiConfig();
    if (!config) return NextResponse.json({ error: "AI 未配置" }, { status: 400 });

    const { searchParams } = new URL(request.url);
    const force = querySchema.parse({ force: searchParams.get("force") ?? undefined }).force;

    // 这里此前多了 `quantity: { gt: 0 }`:于是「已经用完」的消耗品既不进「按用量快用完」,
    // 也不进模型的上下文 —— 而月报的「快用完了」会列它(项目自己的口径:用完的正是该补货的东西,
    // 不该凭空消失)。用完的那件不再参与「即将到期」提醒,那条过滤在下面单独加。
    const items = await prisma.item.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, category: true, type: true, unit: true, quantity: true, remainingPercent: true, expiryDate: true, updatedAt: true, consumeRate: true, minQuantity: true, restockPausedUntil: true },
      orderBy: { updatedAt: "desc" },
      take: 60,
    });
    if (!items.length) return NextResponse.json({ error: "库存为空" }, { status: 400 });

    const fingerprint = fingerprintOf(items);
    const cached = cache.get(user.id);
    if (!force && cached && cached.fingerprint === fingerprint && Date.now() - cached.at < TTL_MS) {
      return NextResponse.json({ ...cached.payload, cached: true });
    }

    const now = Date.now();
    // 限流放在**缓存之后、真正调模型之前**:计的是"要花钱的调用",不是"请求数" ——
    // 概览页每次加载都会问一次,缓存命中的那些不该扣额度。
    // 由来(实测):这个接口原来是四个 AI 接口里**唯一没有限流**的,而 `?force=1` 还能绕过缓存:
    // 连打 25 次 force,拿到 25 次 200 —— 也就是 25 次真实模型调用(每次带 60 件物品的上下文)。
    // 用户填的是自己的 Key,这条漏了就是直接烧钱。
    const guard = rateLimit(`ai-insights:${user.id}`, 10, 60_000);
    if (!guard.ok) {
      return NextResponse.json(
        { error: `AI 建议刷新得太频繁,请 ${guard.retryAfter} 秒后再试(一分钟最多 10 次)`, code: "AI_RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(guard.retryAfter) } },
      );
    }
    const daysLeft = (item: { expiryDate: Date | null }) => (item.expiryDate ? daysUntilLocalDay(item.expiryDate, now) : Number.NaN);
    // 筛选与上报用**同一个**天数:此前上报那份是拿原始时间戳相减的,今天到期的东西在中午之后会报成 -1
    // 「已经用完」的东西不再提醒过期(与提醒中心同一个口径),所以这一条自己带上 quantity > 0。
    const expiring = items.filter((item) => item.quantity > 0 && item.expiryDate && isExpiringSoonDays(daysLeft(item), EXPIRING_URGENT_DAYS)).map((item) => ({ name: item.name, days: daysLeft(item) }));
    const forecast = restockForecast(items.map((item) => ({
      id: item.id, name: item.name, category: item.category, type: item.type, unit: item.unit,
      quantity: item.quantity, remainingPercent: item.remainingPercent, consumeRate: item.consumeRate ?? null, expiryDate: item.expiryDate?.toISOString() ?? null,
      // 这一项漏过一次(2026-11-27 实测):不传就等于「暂停补货」不生效,用户点名暂停的物品会进模型的清单
      restockPausedUntil: item.restockPausedUntil?.toISOString() ?? null,
    })));
    const lowStock = items.filter((item) => item.type === "CONSUMABLE" && item.minQuantity > 0 && item.quantity <= item.minQuantity).map((item) => item.name);

    const snapshot = {
      // 与月报的「物品」同一口径:非删除即算(用完但还留着等补货的也算一件)
      物品总数: items.length,
      即将到期: expiring.slice(0, 6),
      按用量快用完: forecast.slice(0, 6).map((row) => ({ 名称: row.name, 还能用几天: row.daysLeft })),
      低于最低库存: lowStock.slice(0, 6),
      分类分布: [...new Set(items.map((item) => item.category))].slice(0, 10),
    };

    const prompt = [
      "你在帮一个中国家庭整理家里的物品库存。根据下面的数据,给出这周最值得做的 3 件事。",
      "要求:",
      "1. 只讲这家人现在能立刻做的事,具体到物品名;",
      "2. 每条一句话,不要太长,语气像家人提醒,不要用「建议您」「请务必」这种客套话;",
      "3. 不要编造数据里没有的物品;没有可说的就少说几条。",
      '只输出 JSON:{"headline":"一句话总结","insights":[{"title":"不超过 8 字","detail":"不超过 40 字","action":"一个短语","itemName":"对应数据中的物品名；没对应物品时省略此字段"}]}',
      `数据:${JSON.stringify(snapshot)}`,
    ].join("\n");

    const response = await aiFetch(chatCompletionsUrl(config.baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, temperature: 0.4, messages: [{ role: "user", content: prompt }] }),
    }, { attempts: 2, timeoutMs: 40000 });

    if (!response.ok) return NextResponse.json({ error: `AI 接口错误(${response.status})` }, { status: 502 });
    const raw = await response.text();
    let content = "";
    try {
      const parsed = JSON.parse(raw) as { choices?: Array<{ message?: { content?: unknown } }> };
      const value = parsed.choices?.[0]?.message?.content;
      content = typeof value === "string" ? value : Array.isArray(value) ? value.map((part) => (typeof part === "object" && part && "text" in part ? String((part as { text?: unknown }).text ?? "") : "")).join("") : "";
    } catch {
      return NextResponse.json({ error: "AI 返回了非 JSON 响应" }, { status: 502 });
    }

    const parsedInsight = parseInsights(content);
    if (!parsedInsight) return NextResponse.json({ error: "AI 没给出可用建议,稍后再试" }, { status: 502 });

    // 把每条建议绑到具体物品上,并按库存状态给出可执行动作。
    // 名称匹配用「包含」+ 取最长,避免「奶」把「巴氏鲜奶」和「酸奶」都匹配掉。
    const byName = [...items].sort((left, right) => right.name.length - left.name.length);
    const forecastIds = new Set(forecast.map((row) => row.id));
    const bound = parsedInsight.insights.map((insight) => {
      // 优先使用明确的 itemName 字段按精确名称绑定,避免模型把「奶」这类泛词写进细节后误绑到另一件物品。
      const namedHit = insight.itemName ? byName.find((item) => item.name === insight.itemName) : undefined;
      const haystack = `${insight.title}${insight.detail}`;
      const fuzzyHits = byName.filter((item) => haystack.includes(item.name));
      const hit = namedHit ?? (fuzzyHits.length === 1 ? fuzzyHits[0] : undefined);
      if (!hit) return insight;
      const canRestock = hit.type === "CONSUMABLE";
      const urgent = forecastIds.has(hit.id) || (hit.minQuantity > 0 && hit.quantity <= hit.minQuantity);
      return { ...insight, itemId: hit.id, itemName: hit.name, kind: (canRestock && urgent ? "restock" : "open") as "restock" | "open" };
    });
    if (!parsedInsight) return NextResponse.json({ error: "AI 没给出可用建议,稍后再试" }, { status: 502 });

    const payload: Payload = {
      headline: parsedInsight.headline,
      insights: bound,
      generatedAt: new Date().toISOString(),
      model: config.model,
      cached: false,
    };
    cache.set(user.id, { fingerprint, payload, at: Date.now() });
    return NextResponse.json(payload);
  } catch (error) {
    return apiError(error);
  }
}