// 「还要等多久」说人话 —— 纯函数,零依赖。
//
// 由来(2026-11-30 实测):限流文案一律写「请 N 秒后再试」,而 N 可以是几千。
// 实测把上传额度用光时,界面原话是「图片上传较频繁,请 3108 秒后再试」——
// 用户得自己把 3108 秒换算成 52 分钟,而且大概率会以为「等一会儿」就行。
// 短等待仍然说秒(3 秒、45 秒),长了换成分钟/小时,并保留秒数便于排查。

/** 把「还要等多少秒」说成人话:3 秒 / 2 分钟 / 约 1 小时 5 分钟。 */
export function waitPhrase(seconds: number): string {
  const total = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `约 ${hours} 小时 ${restMinutes} 分钟` : `约 ${hours} 小时`;
}

/** 限流响应用的那一句:`<前缀>,请 <多久>后再试`。 */
export function retryAfterMessage(prefix: string, seconds: number): string {
  return `${prefix},请 ${waitPhrase(seconds)}后再试`;
}
