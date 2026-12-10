/**
 * 媒体键 / 托盘播放控制的转发中心。
 *
 * ## 为什么需要这一层
 *
 * 主进程能用 `globalShortcut` 捕获键盘上的媒体键（播放/暂停、
 * 上一首、下一首），也能从托盘菜单发「暂停播放」指令。但这些事件
 * 都发生在主进程，而真正持有 `<video>` 元素的是渲染进程里的
 * 播放器组件（点播 `Player`、直播 `LivePlayer`）。
 *
 * 中间缺少一个「谁当前在放」的登记处，所以原来的托盘
 * 「暂停 / 继续播放」菜单**是个死功能** —— 主进程发了
 * `WINDOW_TOGGLE_PLAY`，渲染进程没有任何地方监听。
 *
 * 这个模块就是那个登记处：播放器挂载时登记自己，卸载时注销；
 * 全局只挂一个监听器，收到指令后转发给当前登记的目标。
 *
 * ## 为什么用模块级单例而不是 Context
 *
 * 同一时刻只可能有一个「主播放器」在响应媒体键（视频页或直播页）。
 * 用模块级变量最直接，也不用为了一个按钮把整棵树包一层 Provider。
 * 播放器卸载时调 `registerMediaTarget(null)` 即可。
 */

/** 播放器能响应媒体键的动作 */
export interface MediaTarget {
  /** 播放 / 暂停切换 */
  toggle: () => void
  /** 下一集（可选：单集视频没有下一集） */
  next?: () => void
  /** 上一集（可选） */
  prev?: () => void
}

/** 当前登记的目标（同一时刻只有一个） */
let current: MediaTarget | null = null

/**
 * 登记 / 注销媒体键目标。
 *
 * 播放器在 `useEffect` 里登记，cleanup 里注销。注销时只清掉
 * 「还是自己」的情况 —— 避免 A 组件卸载时把 B 组件刚登记的
 * 目标一起清掉（切页时两个页面的 effect 执行顺序不保证）。
 */
export function registerMediaTarget(target: MediaTarget | null): void {
  current = target
}

/**
 * 注销指定目标。
 *
 * 只在当前登记的就是它时才清空。这样「视频页 → 直播页」快速切换时，
 * 即使视频页的 cleanup 后执行，也不会把直播页刚登记的目标弄丢。
 */
export function unregisterMediaTarget(target: MediaTarget): void {
  if (current === target) current = null
}

/** 触发播放/暂停（媒体键、托盘菜单共用） */
export function triggerToggle(): void {
  current?.toggle()
}

/** 触发下一集；没有目标时静默忽略 */
export function triggerNext(): void {
  current?.next?.()
}

/** 触发上一集；没有目标时静默忽略 */
export function triggerPrev(): void {
  current?.prev?.()
}
