// 离线待发队列的「纯」部分:操作长什么样、什么该重试、重试等多久。
//
// 为什么单独一个文件:队列本身要碰 IndexedDB(那是 I/O,不好单测),但**决策**是纯的 ——
// 一个失败响应该不该重试、下一次该等多久、队列里有几条待发。这些错了,后果很具体:
// 把 400(校验不过)当可重试,队列会永远卡在一个做不成的操作上;
// 把网络错当即时失败,用户的离线改动就白做了。
//
// 幂等键沿用服务端那把钥匙(x-guiwu-op-id,见 lib/idempotency 与 SyncOperation 表):
// 重放时带同一个 opId,服务端见过就回上次的结果,不会多扣一件。

export type OutboxMethod = "POST" | "PATCH" | "DELETE";

export type OutboxOperation = {
  /** 幂等键;服务端据此去重 */
  opId: string;
  accountId?: string;
  blocked?: boolean;
  method: OutboxMethod;
  url: string;
  body: unknown;
  createdAt: number;
  attempts: number;
  lastError: string | null;
  /** 最近一次尝试的时刻(epoch ms);没试过是 null。退避判定靠它 */
  lastAttemptAt?: number | null;
  /** 界面上说清「这是什么操作」(例如「消耗 1 件 · 可口可乐」) */
  label: string;
};

/** 8–120 位、只含 [A-Za-z0-9._:-] —— 与 lib/idempotency 的 normalizeOpId 白名单一致。 */
export function makeOpId(now = Date.now(), random: () => number = Math.random): string {
  const tail = Math.floor(random() * 0xffffffff).toString(36);
  const mid = Math.floor(random() * 0xffff).toString(36);
  return `offline:${now.toString(36)}:${mid}:${tail}`;
}

export function makeOperation(
  input: { method: OutboxMethod; url: string; body?: unknown; label: string },
  now = Date.now(),
  random: () => number = Math.random,
): OutboxOperation {
  return {
    opId: makeOpId(now, random),
    method: input.method,
    url: input.url,
    body: input.body ?? null,
    createdAt: now,
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
    label: input.label,
  };
}

/**
 * 这次失败该不该重试?
 *
 * @param status HTTP 状态码;`null` 表示根本没拿到响应(断网、请求被掐) —— 那是**最该重试**的一种。
 * 4xx 一律不重试(除了 408 请求超时、429 太频繁):校验不过的请求,重试一百次还是不过,
 * 只会把队列卡死在第一位、让后面的操作永远发不出去。
 */
export function isRetryable(status: number | null): boolean {
  if (status === null) return true;
  if (status === 408 || status === 429) return true;
  if (status >= 500) return true;
  return false;
}

/** 指数退避:1s、2s、4s… 上限 60s。attempts 从 0 开始。 */
export function nextDelayMs(attempts: number): number {
  const base = 1000;
  const capped = Math.min(Math.max(attempts, 0), 6);
  return Math.min(base * 2 ** capped, 60_000);
}

/**
 * 这一条现在到点了吗?
 *
 * 由来(2026-11-30 实测代码):`nextDelayMs` 一直只有单测在用 —— 真正发队列的循环是**固定 30 秒**
 * 试一次,不管这条已经连续失败了多少回。也就是说「指数退避」只是注释里的说法:
 * 上游持续 500 时,客户端一直每 30 秒重试同一条,`attempts` 记了却没人看。
 *
 * 现在按 attempts 算出的退避差决定「到点没有」;没试过的、以及时钟被改动
 * (lastAttemptAt 落在未来)的一律照常尝试 —— 不能因为一段脏数据把队列永久卡住。
 */
export function shouldAttemptNow(operation: OutboxOperation, now = Date.now()): boolean {
  const last = operation.lastAttemptAt;
  if (typeof last !== "number" || !Number.isFinite(last)) return true;
  if (last > now) return true;
  return now - last >= nextDelayMs(operation.attempts);
}

/** 待发(还没成功)的条数 —— 徽章上显示的就是它。 */
export function pendingCount(queue: readonly OutboxOperation[]): number {
  return queue.length;}

/**
 * 横幅上那句「还没同步」该怎么说。
 *
 * 由来(2026-11-30 实测代码):横幅一直写「有 N 条改动还没同步 · 联网后会自动发送」,
 * 而这句在**已经联网、但服务端一直 500** 时是错的:用户明明连着网,却被告知「联网后就会发」,
 * 于是只会反复断开重连 Wi-Fi。队列里其实记着最后一次的失败原因,把它说出来就行。
 *
 * @param offline 浏览器报告离线(此时「联网后会自动发送」才是准确的说法)
 * @param lastError 队列里最老那条的最后一次错误(没有就给 null)
 */
export function pendingBannerText(pending: number, options: { offline: boolean; lastError?: string | null }): string {
  const base = `有 ${pending} 条改动还没同步`;
  const reason = options.lastError?.trim();
  if (options.offline) return `${base} · 联网后会自动发送`;
  if (reason) return `${base}:上次没发出去(${reason})· 会按退避自动重试`;
  return `${base} · 正在自动重试`;
}

/**
 * 这次失败该不该**记进队列等下次**?
 *
 * 只有"根本没拿到响应"(`status === null`:断网、连接被掐)才记。
 * 服务端明确拒绝(校验不过、没权限、重复)记下来没有意义 —— 恢复网络后重放一次还是被拒,
 * 而它会把队列里后面的操作一起堵在第一位。
 *
 * 注意这与 {@link isRetryable} 不是一回事:那个管的是"已经在队列里的一条,下次还要不要再试"
 * (5xx / 429 / 408 值得再试),这个管的是"要不要把它收进队列"(只有网络层失败才收)。
 * 两种判断混用会出两种错:把 400 收进队列 → 队列卡死;把断网当拒绝 → 用户的改动直接丢。
 */
export function shouldQueue(status: number | null): boolean {
  return status === null;
}

/** 队列里最老的一条:重放要按顺序来,不然「先建后改」会乱。 */
export function oldest(queue: readonly OutboxOperation[]): OutboxOperation | null {
  return queue.reduce<OutboxOperation | null>((best, row) => (!best || row.createdAt < best.createdAt ? row : best), null);
}

/** A rejected operation remains available for review without holding up the queue. */
export function accountQueue(rows: readonly OutboxOperation[], accountId: string) {
  const owned = rows.filter(row => accountId && row.accountId === accountId);
  return { pending: owned.filter(row => !row.blocked), failed: owned.filter(row => row.blocked),
    legacy: rows.filter(row => !row.accountId).length };
}
