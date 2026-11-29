// 「后台自动分析」队列的**记账部分** —— 纯函数,零依赖,可单测。
//
// 由来(2026-11-30 实测代码):队列的状态散在 ai-queue.ts 的几个模块级变量里
// (queue / pending / retried),而 `retried` 是个**只增不减**的 Set:
//   · 一件物品失败过一次之后,它的 id 永远留在里面 —— 用户后来重新分析又失败时,
//     本该有的「第二次机会」被当成「已经重试过了」直接放弃;
//   · 而且这个 Set 只增不减,长跑进程里会一直变大。
// 另外 `const retried = new Set()` 原本声明在 `drain()` **之后**(函数声明会提升,
// 变量却不会)—— 现在没人踩到,纯属运气。
//
// 所以把记账抽到这里,规则写成纯函数;ai-queue.ts 只负责真正调模型与落库。

export type AnalysisQueueState = {
  /** 等待分析的物品 id,先进先出 */
  queue: string[];
  /** 已入队、还没结束的 id(用来去重) */
  pending: string[];
  /** 已经给过一次重试机会的 id(成功后要清掉) */
  retried: string[];
  /** 是否正在跑(单并发) */
  running: boolean;
};

export const EMPTY_ANALYSIS_QUEUE: AnalysisQueueState = { queue: [], pending: [], retried: [], running: false };

/** 入队;已经在队列里的 id 直接忽略(同一件物品不重复分析)。 */
export function enqueueAnalysis(state: AnalysisQueueState, itemId: string): AnalysisQueueState {
  if (state.pending.includes(itemId)) return state;
  return { ...state, queue: [...state.queue, itemId], pending: [...state.pending, itemId] };
}

/** 取出下一条并标记「正在跑」;队列空时返回 null。 */
export function startNextAnalysis(state: AnalysisQueueState): { state: AnalysisQueueState; itemId: string | null } {
  if (state.running || !state.queue.length) return { state, itemId: null };
  const [itemId, ...rest] = state.queue;
  return { state: { ...state, queue: rest, running: true }, itemId };
}

/**
 * 一条分析结束。
 * - `done`:成功 —— 出队并**清掉重试记录**,这样它以后再次入队失败时仍有第二次机会;
 * - `failed`:失败 —— 第一次失败重排一次(留在队列末尾、保持 pending);第二次失败就放弃并出队。
 */
export function settleAnalysis(state: AnalysisQueueState, itemId: string, outcome: "done" | "failed"): AnalysisQueueState {
  const withoutPending = { ...state, pending: state.pending.filter((entry) => entry !== itemId) };
  if (outcome === "done") {
    return { ...withoutPending, retried: state.retried.filter((entry) => entry !== itemId), running: false };
  }
  if (!state.retried.includes(itemId)) {
    return { ...state, queue: [...state.queue, itemId], retried: [...state.retried, itemId], running: false };
  }
  return { ...withoutPending, retried: state.retried.filter((entry) => entry !== itemId), running: false };
}

/** 队列里还有没有活干(供日志/调试)。 */
export function analysisQueueSize(state: AnalysisQueueState): { queued: number; pending: number } {
  return { queued: state.queue.length, pending: state.pending.length };
}
