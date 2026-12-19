import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { apiError, requireWritableUser } from "@/lib/api";
import { bulkItemPatchSchema } from "@/lib/validation";
import { z } from "zod";
import { planItemUpdate, recordConsumeFromUpdate, type ItemFieldPatch } from "@/lib/item-update";
import { deleteStoredImage } from "@/lib/oss";

class MoveConflict extends Error {}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireWritableUser();
    const parsed = bulkItemPatchSchema.parse(await request.json());
    const { ids, restore, sourceLocationId, ...data } = parsed;
    // restore 供 toast 的「撤销」使用:清空 deletedAt 而不是改字段。
    if (restore) {
      const restored = await prisma.$transaction(async (tx) => {
        const rows = await tx.item.findMany({ where: { id: { in: ids }, deletedAt: { not: null } }, select: { id: true, name: true } });
        await tx.item.updateMany({ where: { id: { in: ids }, deletedAt: { not: null } }, data: { deletedAt: null } });
        if (rows.length) await tx.activityLog.createMany({ data: rows.map((item) => ({ action: "RESTORE", itemId: item.id, itemName: item.name, userId: user.id, detail: "批量从回收站恢复" })) });
        return rows.length;
      });
      return NextResponse.json({ count: restored });
    }
    if (data.locationId) {
      const location = await prisma.location.findUnique({ where: { id: data.locationId } });
      if (!location) return NextResponse.json({ error: "存放位置不存在" }, { status: 400 });
    }
    if (sourceLocationId) {
      if (data.locationId === undefined || sourceLocationId === data.locationId) return NextResponse.json({ error: "请选择其他位置" }, { status: 400 });
      const count = await prisma.$transaction(async tx => {
        const where = { id: { in: ids }, locationId: sourceLocationId, deletedAt: null };
        const rows = await tx.item.findMany({ where, select: { id: true, name: true } });
        if (rows.length !== ids.length) throw new MoveConflict();
        const moved = await tx.item.updateMany({ where, data: { locationId: data.locationId } });
        if (moved.count !== ids.length) throw new MoveConflict();
        await tx.activityLog.createMany({ data: rows.map(item => ({ action: "UPDATE", itemId: item.id, itemName: item.name, userId: user.id, detail: "从空间移出物品" })) });
        return moved.count;
      });
      return NextResponse.json({ count });
    }
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.item.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true, type: true, unit: true, category: true, quantity: true, remainingPercent: true } });
      // 逐件走**和单条编辑同一份**语义(lib/item-update):数量按各自单位归一化、耐用品清到期日、
      // 重算存放建议与自动标签;余量下降时补一条消耗流水并重算日均消耗。
      // 此前这里直接写字段,于是同一件事两个入口结果不同(实测:改成耐用品后到期日还在、
      // 余量 80→20 一条流水都不记、改分类后标签停在旧值)。
      for (const item of updated) {
        const plan = planItemUpdate(item, data as ItemFieldPatch);
        const learnedRate = await recordConsumeFromUpdate(tx, { itemId: item.id, itemName: item.name, userId: user.id, plan });
        await tx.item.update({ where: { id: item.id }, data: learnedRate === null ? plan.data : { ...plan.data, consumeRate: learnedRate } });
      }
      if (updated.length) await tx.activityLog.createMany({ data: updated.map((item) => ({ action: "UPDATE", itemId: item.id, itemName: item.name, userId: user.id, detail: "批量更新物品" })) });
      return updated.length;
    });
    return NextResponse.json({ count: result });
  } catch (error) {
    if (error instanceof MoveConflict) return NextResponse.json({ error: "空间内容已变动，请刷新后重新选择" }, { status: 409 });
    return apiError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requireWritableUser();
    const body = await request.json().catch(() => ({}));
    const ids = z.array(z.string().trim().min(1).max(80)).min(1, "请选择物品").max(100, "单次最多删除 100 件物品").parse(body.ids);
    // 永久删除(清空回收站):**只对已经在回收站里的物品生效** —— 这是一道安全栏,
    // 免得有人拿批量接口把在用的东西一次抹掉(单件永久删除那条路有明确二次确认)。
    const permanent = body.permanent === true;
    // 事务里只碰数据库;删文件是外部副作用,放到事务提交之后再做。
    let imagesToDelete: string[] = [];
    const result = await prisma.$transaction(async (tx) => {
      if (permanent) {
        const trashed = await tx.item.findMany({ where: { id: { in: ids }, deletedAt: { not: null } }, select: { id: true, name: true, imageUrl: true } });
        if (!trashed.length) return 0;
        await tx.item.deleteMany({ where: { id: { in: trashed.map((item) => item.id) } } });
        await tx.activityLog.createMany({ data: trashed.map((item) => ({ action: "DELETE_PERMANENT", itemName: item.name, userId: user.id, detail: "永久删除物品(历史关联已保留为名称快照)" })) });
        imagesToDelete = trashed.map((item) => item.imageUrl).filter((url): url is string => Boolean(url));
        return trashed.length;
      }
      const updated = await tx.item.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true } });
      await tx.item.updateMany({ where: { id: { in: ids }, deletedAt: null }, data: { deletedAt: new Date() } });
      if (updated.length) await tx.activityLog.createMany({ data: updated.map((item) => ({ action: "DELETE", itemId: item.id, itemName: item.name, userId: user.id, detail: "批量移入回收站" })) });
      return updated.length;
    });
    // 图片删不掉不该让整次操作失败(数据已经删了),所以逐个吞掉错误。
    for (const url of imagesToDelete) await deleteStoredImage(url).catch(() => undefined);
    return NextResponse.json({ count: result });
  } catch (error) { return apiError(error); }
}
