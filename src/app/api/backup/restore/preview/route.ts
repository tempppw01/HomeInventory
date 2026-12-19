import type { NextRequest } from "next/server";
import { requireAdminUser, apiError } from "@/lib/api";
import { restoreBackup } from "@/lib/restore-backup";

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdminUser();
    return await restoreBackup(request, user.id, true);
  } catch (error) { return apiError(error); }
}
