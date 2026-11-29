// 图片解码失败时,给用户一句能照做的话。
//
// 由来(实测):损坏内容 / 零字节 / 像素超上限,三种情况都落成
// **500「服务器暂时开小差了,请稍后重试」** —— 用户只会反复重试。
// 尤其像素超上限这一条:应用把上限设在 4000 万像素,而**很多手机的 4800 万像素模式**一拍就超,
// 于是"上传一张原图"看起来像服务坏了。

/** 与 upload 路由共用的上限(路由与文案从此只认这一处)。 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 40_000_000;

/**
 * 客户端压缩的档位:先按 1800px / 0.82 压一次;若**结果仍超过服务端上限**,再降档重来。
 *
 * 由来(2026-11-30 实测代码):物品弹窗允许选 20MB 的图,而服务端上限是 5MB ——
 * 中间的 `compressImage` 只做「缩到 1800px + JPEG 0.82」,**不看压完多大**。
 * 细节多、噪点重的照片压完仍可能超 5MB,于是用户选完图、等上传,最后被服务端拒掉。
 * 档位放在这里(纯函数,有单测),组件按档位重试,而不是把 5MB 这个数抄到第三处。
 */
export const IMAGE_COMPRESSION_STEPS: ReadonlyArray<{ maxSide: number; quality: number }> = [
  { maxSide: 1800, quality: 0.82 },
  { maxSide: 1400, quality: 0.75 },
  { maxSide: 1000, quality: 0.7 },
  { maxSide: 800, quality: 0.7 },
];

/** 第 n 次尝试用哪一档(超出档位表就停在最后一档)。 */
export function compressionStep(attempt: number): { maxSide: number; quality: number } {
  const index = Math.max(0, Math.min(Math.floor(attempt), IMAGE_COMPRESSION_STEPS.length - 1));
  return IMAGE_COMPRESSION_STEPS[index];
}

/**
 * 把 sharp 解码/编码的失败翻译成中文。
 * 未知错误返回 null,让调用方走通用的 apiError(不要假装认识所有错误)。
 */
export function sharpFailureMessage(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/pixel limit|too large|exceeds pixel/i.test(message)) {
    return `这张图片的像素太多(上限 ${Math.round(MAX_IMAGE_PIXELS / 10000)} 万像素),请先缩小或裁剪后再上传 —— 手机相机的高像素模式(例如 4800 万)常见这一条`;
  }
  if (/unsupported image format|input buffer|corrupt|invalid|premature end|End of file/i.test(message)) {
    return "这个文件不是有效的图片(可能已损坏或格式不对),请换一张 JPG、PNG、WebP 或 GIF";
  }
  if (/unsupported colour|unsupported color|channels/i.test(message)) {
    return "这张图片的颜色格式不支持,请另存为普通的 JPG 或 PNG 后再上传";
  }
  return null;
}