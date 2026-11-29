// 归物助手那个悬浮球的位置规则 —— 纯函数,零依赖。
//
// 为什么单独抽出来:这个球在手机上**可以拖着放**(位置存在 localStorage 里),
// 而「拖到屏幕外就再也点不到」是这类悬浮按钮最典型的坑:
//   · 拖到右下角外面 → 球只剩一半,手指够不着;
//   · 竖屏拖到最底下 → 横过来之后,原来的坐标落在可视区外;
//   · 上次在小屏上存的坐标,换到大屏(或反过来)照原样恢复。
// 组件里原先是一段内联的 useCallback,规则没法单测,只能靠人拖来拖去试。
// 现在规则在这里,组件只负责把窗口尺寸传进来。

export type AssistantPosition = { x: number; y: number };

export type ViewportMetrics = {
  /** 视口宽 */
  width: number;
  /** 视口高 */
  height: number;
  /** 悬浮球本身边长 */
  buttonSize: number;
  /** 与左右边缘的最小间隙 */
  edge: number;
  /** 底部要留出的空间(移动端底栏 + 安全区) */
  bottomClearance: number;
};

/**
 * 把候选坐标夹回**看得见、点得到**的范围里。
 * 视口比球还小时也返回一个有效坐标(取左上角间隙),而不是负数或 NaN。
 */
export function clampAssistantPosition(candidate: AssistantPosition, metrics: ViewportMetrics): AssistantPosition {
  const { width, height, buttonSize, edge, bottomClearance } = metrics;
  const maxX = Math.max(edge, width - buttonSize - edge);
  const maxY = Math.max(edge, height - buttonSize - bottomClearance);
  const x = Number.isFinite(candidate.x) ? candidate.x : maxX;
  const y = Number.isFinite(candidate.y) ? candidate.y : maxY;
  return {
    x: Math.min(Math.max(x, edge), maxX),
    y: Math.min(Math.max(y, edge), maxY),
  };
}

/** 默认位置:右下角,离底栏留出 bottomClearance。 */
export function defaultAssistantPosition(metrics: ViewportMetrics): AssistantPosition {
  return clampAssistantPosition({ x: metrics.width - metrics.buttonSize - metrics.edge, y: metrics.height - metrics.buttonSize - metrics.bottomClearance }, metrics);
}
