import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { normalizedPurchaseName } from "@/lib/shopping-list";
import { localDateOf } from "@/lib/local-date";
import { prisma } from "@/lib/prisma";
import { itemSchema } from "@/lib/validation";
import { apiError, requireWritableUser } from "@/lib/api";
import { requireUser } from "@/lib/account-auth";
import { createItemCode } from "@/lib/item-code";
import { matchesSearch, searchTerms } from "@/lib/item-search";
import { locationPathsById } from "@/lib/location-path";
import { normalizeItemQuantity } from "@/lib/item-metrics";
import { itemInsightFields } from "@/lib/item-insight";
import { enqueueItemAnalysis } from "@/lib/ai-queue";
import { ensureRestockSuggestion } from "@/lib/restock-suggestion";
import { compressedJson } from "@/lib/next-json";
import { normalizeOpId, runOnce } from "@/lib/idempotency";

export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const terms = searchTerms(request.nextUrl.searchParams.get("q") ?? "");
    // 先用最长的一个词缩小查询范围，避免把任意长度的搜索拆成大量 SQL 条件。
    // 子空间也能命中上级名称。其余词由列表共用的匹配函数逐一核对。
    const search = terms.reduce((longest, term) => term.length > longest.length ? term : longest, "");
    const paths = locationPathsById(search ? await prisma.location.findMany({
      select: { id: true, name: true, parentId: true },
    }) : []);
    const locationIds = [...paths].filter(([, path]) => path.toLowerCase().includes(search)).map(([id]) => id);
    const deleted = request.nextUrl.searchParams.get("deleted") === "1";
    const exportData = request.nextUrl.searchParams.get("export") === "1";
    const includeDeleted = request.nextUrl.searchParams.get("includeDeleted") === "1";
    const candidates = await prisma.item.findMany({
      where: {
        deletedAt: deleted ? { not: null } : includeDeleted ? undefined : null,
        OR: search ? [
          { name: { contains: search } }, { itemCode: { contains: search } }, { barcode: { contains: search } },
          { lotNumber: { contains: search } }, { serialNumber: { contains: search } }, { loanedTo: { contains: search } },
          { category: { contains: search } }, { notes: { contains: search } }, { autoTags: { contains: search } },
          { location: { name: { contains: search } } }, { locationId: { in: locationIds } },
        ] : undefined,
      },
      include: { location: true },
      orderBy: { updatedAt: "desc" },
    });
    const items = search
      ? candidates.filter((item) => matchesSearch(item, terms, paths.get(item.locationId ?? "")))
      : candidates;
    // 导出分支**一个字节都不动**:那是备份用的完整转储,格式就是契约
    if (exportData) return new NextResponse(JSON.stringify(items, null, 2), { headers: { "Content-Type": "application/json", "Content-Disposition": "attachment; filename=home-inventory-items.json" } });
    // 列表响应只需要位置的名字:界面读 item.location 的地方全都在读 .name,
    // 而整份位置实体(icon/color/parentId/时间戳)在**每一行**里重复出现,
    // 1200 件物品时占了整份载荷的约 1/5。完整字段请走 /api/dashboard 的 locations。
    return compressedJson(items.map(({ location, ...rest }) => ({ ...rest, location: location ? { id: location.id, name: location.name } : null })), request);
  } catch (error) {
    return apiError(error);
  }
}

class RestockConflict extends Error {}

export async function POST(request: NextRequest) {
  try {
    const user = await requireWritableUser();
    const owner = request.headers.get("x-guiwu-account");
    if (owner && owner !== user.id) return NextResponse.json({ error: "账号已切换，请刷新后使用原账号同步" }, { status: 409 });
    const input = await request.json();
    const { recordPurchase, purchaseStore, ...parsed } = itemSchema.parse(input);
    const normalized = { ...parsed, quantity: normalizeItemQuantity(parsed.quantity, parsed.unit) };
    const data = normalized.type === "DURABLE" ? { ...normalized, expiryDate: null } : normalized;
    // 客户端(含离线队列重放)带的唯一操作号:同一个号只录入一次。
    // 断网时记下的「录入物品」会在恢复网络后重放,而重放多一次就是家里凭空多一件东西。
    const opId = normalizeOpId(request.headers.get("x-guiwu-op-id"));
    const target = z.object({ id: z.string().min(1).max(80), updatedAt: z.string().datetime() }).optional().parse(input.restock);
    if (target && (!opId || data.quantity <= 0 || parsed.quantity !== data.quantity)) {
      return NextResponse.json({ error: "补货需要操作编号和有效的新增数量" }, { status: 400 });
    }
    const outcome = await runOnce(opId, "item.create", () => prisma.$transaction(async (tx) => {
      if (target) {
        const row = await tx.item.findUnique({ where: { id: target.id } });
        if (!row || row.deletedAt || row.updatedAt.toISOString() !== target.updatedAt) throw new RestockConflict("记录已变动，请刷新库存后重新选择补货对象");
        if (row.type !== "CONSUMABLE" || data.type !== row.type || normalizedPurchaseName(row.name) !== normalizedPurchaseName(data.name) ||
            row.unit !== data.unit || row.openedOn || data.openedOn || row.remainingPercent !== 100 || data.remainingPercent !== 100 ||
            (data.barcode && row.barcode !== data.barcode) || (data.locationId && data.locationId !== row.locationId) ||
            (data.lotNumber && data.lotNumber !== row.lotNumber) || (data.expiryDate && localDateOf(data.expiryDate) !== localDateOf(row.expiryDate)) ||
            (data.price != null && row.price !== data.price)) throw new RestockConflict("规格、批次、余量或单价不一致，请单独录入");
        const quantity = Number((row.quantity + data.quantity).toFixed(10));
        if (quantity <= row.quantity || quantity > 999999) throw new RestockConflict("请检查补货后的总数量");
        const changed = await tx.item.updateMany({ where: { id: row.id, updatedAt: row.updatedAt, deletedAt: null }, data: { quantity } });
        if (!changed.count) throw new RestockConflict("记录已变动，请刷新后再试");
        if (recordPurchase && data.price != null) await tx.priceRecord.create({ data: {
          itemId: row.id, itemName: row.name, category: row.category, unitPrice: data.price, quantity: data.quantity,
          totalPrice: data.price * data.quantity, purchasedAt: data.purchaseDate || new Date(), store: purchaseStore,
        } });
        await tx.activityLog.create({ data: { action: "UPDATE", itemId: row.id, itemName: row.name, userId: user.id, detail: "补货 +" + data.quantity + row.unit } });
        return tx.item.findUniqueOrThrow({ where: { id: row.id }, include: { location: true } });
      }
      // 后台自动洞察:不依赖任何用户操作,保存时就把存放建议与标签算好。
      const created = await tx.item.create({ data: { ...data, itemCode: createItemCode(), ...itemInsightFields({ name: data.name, category: data.category, unit: data.unit, type: data.type as unknown as "DURABLE" | "CONSUMABLE" }) }, include: { location: true } });
      if (recordPurchase && data.price != null) {
        // 计量单位(kg/L/ml)允许小数，采购流水必须按真实数量记账。
        // 只有空值才回退为 1，不能把 0.5 kg 误算成 1 kg。
        const purchasedQuantity = typeof data.quantity === "number" && data.quantity > 0 ? data.quantity : 1;
        await tx.priceRecord.create({ data: { itemId: created.id, itemName: created.name, category: created.category, unitPrice: data.price, quantity: purchasedQuantity, totalPrice: data.price * purchasedQuantity, purchasedAt: data.purchaseDate || new Date(), store: purchaseStore } });
      }
      await tx.activityLog.create({ data: { action: "CREATE", itemId: created.id, itemName: created.name, userId: user.id, detail: "录入物品" } });
      return created;
    }));
    if (outcome.replay) {
      // 重放:上次已经录进去了。有结果就把上次那条原样回给他(多一个 deduplicated 标记);
      // 结果还没写回来时说清「在处理」,**绝不重复建一件**。
      if (outcome.result) return NextResponse.json({ ...outcome.result, deduplicated: true }, { status: 201 });
      if (outcome.stale) return NextResponse.json({ error: "这次操作没能确认结果,请再操作一次(系统没有自动重做,免得重复建一条)", deduplicated: true }, { status: 409 });
      return NextResponse.json({ error: "这件物品正在录入,请稍后刷新", deduplicated: true }, { status: 503 });
    }
    const item = outcome.result;

    // 放进事务里:此前是「先查后建」,并发请求会各建一条(实测 6 个并发 → 6 条重复建议)
    await prisma.$transaction((tx) => ensureRestockSuggestion(tx, item));
    // 后台自动分析:不 await,保存立刻返回;结果稍后写回 aiSummary 等字段。
    if (!target && input.allowAnalysis === true) enqueueItemAnalysis(item.id);
    return NextResponse.json(item, { status: 201 });
  } catch (error) {
    if (error instanceof RestockConflict) return NextResponse.json({ error: error.message }, { status: 409 });
    return apiError(error);
  }
}
