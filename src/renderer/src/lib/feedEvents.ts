/**
 * 刷视频页的跨组件事件名。
 *
 * 单独放一个模块，避免 Layout / MobileNav 直接 import 页面组件
 * （页面组件体积大，且会造成循环依赖风险）。
 */

/**
 * 「已经处在刷视频页时，再次点击侧边栏/底栏的『刷视频』」派发的刷新事件。
 *
 * 语义区分：
 *   - 从其他分区进入 /feed  → 恢复上次会话，**不刷新**
 *   - 已在 /feed 再点一次    → 派发本事件，真正刷新推荐流
 */
export const FEED_REFRESH_EVENT = 'bili:feed-refresh'
