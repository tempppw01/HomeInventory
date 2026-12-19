import { stat } from "node:fs/promises";
import path from "node:path";
import type { OssConfig } from "@/lib/oss";

/** Reports referenced image URLs without reading or uploading their content. */
export async function inspectPhotos(rows: unknown[], config: OssConfig | null) {
  const refs = rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const source = row as Record<string, unknown>;
    return [source.imageUrl, source.thumbnailUrl].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  });
  const unique = [...new Set(refs)];
  const local = unique.filter(url => /^\/api\/uploads\/items\/\d{4}\/\d{2}\/[\w-]+\.(jpg|jpeg|png|webp)$/i.test(url));
  let missing = 0;
  for (let i = 0; i < local.length; i += 16) {
    await Promise.all(local.slice(i, i + 16).map(async url => {
      if (!config || !["local", "both"].includes(config.storageMode) ||
          !(await stat(path.join(config.localDirectory, url.slice("/api/uploads/".length))).catch(() => null))?.isFile()) missing++;
    }));
  }
  return { referenced: unique.length, missing, unchecked: unique.length - local.length };
}
