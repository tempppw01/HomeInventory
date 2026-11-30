import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { locationSchema } from "@/lib/validation";
import { apiError, requireWritableUser } from "@/lib/api";
import { requireUser } from "@/lib/account-auth";
import { compressedJson } from "@/lib/next-json";

/**
 * 空间清单。
 *
 * 由来(2026-12-01 实测):这个资源一直只有 POST / PATCH / DELETE,**没有 GET** ——
 * 界面上取空间走的是 /api/dashboard,所以一直没人发现;可对任何按 REST 用它的人来说
 * (脚本、集成、手写探针)`/api/locations` 是个「查不到列表」的资源,写起来很别扭。
 * 字段与 dashboard 里那份一致(id / name / parentId / icon / color),顺序按名称。
 */
export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const locations = await prisma.location.findMany({
      select: { id: true, name: true, parentId: true, icon: true, color: true },
      orderBy: { name: "asc" },
    });
    return compressedJson(locations, request);
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireWritableUser();
    const data = locationSchema.parse(await request.json());
    if (data.parentId && data.parentId === request.nextUrl.searchParams.get("id")) return NextResponse.json({ error: "空间不能设为自己的上级" }, { status: 400 });
    const location = await prisma.$transaction(async (tx) => {
      const created = await tx.location.create({ data });
      await tx.activityLog.create({ data: { action: "LOCATION_CREATE", userId: user.id, detail: `新建位置：${created.name}` } });
      return created;
    });
    return NextResponse.json(location, { status: 201 });
  } catch (error) {
    return apiError(error);
  }
}
