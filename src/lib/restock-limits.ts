// 「该补货」的阈值 —— 只在这里定义一份。
//
// 为什么单独一个文件:液体余量这条线(`<= 20%`)此前**抄了三份** ——
// 客户端的 isLowStock、服务端生成采购建议的 needsRestock、以及两处只说文案的界面
// (提醒中心的「剩余量仅 x%」措辞、物品详情页把它标红)。三份各写一个 20,
// 改一处就会变成「列表说该补货、服务端不生成采购项」这种对不上的状态。
//
// 与 item-metrics 的关系:那个文件拥有「什么算液体」(isLiquidConsumable)。
// 数值放这里、不放低库存判定里,是为了让 item-metrics 引用它而不产生循环依赖
// (low-stock ⇄ item-metrics 本来就互相引用,不该再往圈里加东西)。

/** 液体(按余量记的)低于这个百分比就算该补货 */
export const LIQUID_LOW_PERCENT = 20;

/**
 * 消耗速度的统计窗口(天)—— 与 src/lib/consume-rate.ts 的 refreshConsumeRate 同一个数。
 *
 * consumeRate 的单位是「**过去 30 天里平均每天用掉多少单位**」(按件消耗一次算 1 个单位,
 * 余量型按落差 × 当时的包装量折算)。数值放在这个零依赖的模块里,
 * 是为了让 item-forecast / item-metrics / spend-forecast 都能引用同一份,不再各写一个 30。
 */
export const CONSUME_RATE_WINDOW_DAYS = 30;

/**
 * 低于这个速度就不下结论(「还能用几天」「每月花费」都不算)。
 *
 * 这条线此前三处各写一个 `0.1`,而它的含义随单位变过:统一成窗口平均之后,
 * `0.1` 意味着「一个月至少用掉 3 个单位」—— 于是不少**用得不快但有规律**的东西
 * (例如一瓶洗洁精用半个月)被判成「没有节奏」,补货提醒与月支出里凭空消失。
 * 现在按单位定义:**一个窗口内至少用掉 1 个单位**就算有节奏。
 */
export const MIN_CONSUME_RATE = 1 / CONSUME_RATE_WINDOW_DAYS;
