/**
 * 列表滚动位置记忆。
 *
 * 解决的实际痛点：
 *   在首页/热门/收藏等长列表里往下翻了很多，点进一个视频看完再返回，
 *   列表跳回顶部，得重新往下翻 —— 这是日常使用中最高频的摩擦之一。
 *
 * 设计要点：
 *   1. 以「路由 pathname」为 key，各页面独立记忆，互不干扰
 *   2. 用 sessionStorage 而非内存 Map：同一窗口内切页有效，
 *      关掉软件后清空（不需要跨会话记住，避免用户下次打开时莫名停在中间）
 *   3. 只记录主滚动容器 `.content` 的位置（Layout 里那个 overflow-y:auto 的 div），
 *      不是 window —— 这个应用 window 本身不滚动
 *   4. 恢复时做一次「存在性校验」：如果目标位置超过当前内容高度
 *      （比如列表还没加载完），就等数据就绪再恢复
 */

const KEY_PREFIX = 'bili:scroll:'
/** 记录阈值：滚动距离太小（<80px）不记，避免顶部附近来回抖动时写一堆无用数据 */
const MIN_RECORD = 80

/**
 * 每个路由「最后已知」的滚动位置（内存）。
 *
 * 为什么需要它：路由切换时 effect cleanup 会被调用，但那时 React 已经把
 * 新页面渲染出来了，.content 的 scrollTop 是新页面的 0。如果 cleanup 里
 * 直接读 DOM 保存，就会把上一个页面正确记录的 800 覆盖成 0（实测踩过）。
 * 所以 cleanup 改为写这个内存里的最后已知值。
 */
const lastKnown = new Map<string, number>()

/** 读取主滚动容器 */
function getScroller(): HTMLElement | null {
  return document.querySelector<HTMLElement>('main[class*="content"]')
}

/** 保存指定路由的滚动位置（滚动过程中调用） */
export function saveScroll(pathname: string): void {
  const el = getScroller()
  if (!el) return
  const top = Math.round(el.scrollTop)
  lastKnown.set(pathname, top)
  try {
    if (top < MIN_RECORD) {
      // 已经回到顶部，清掉旧记录，避免下次进来反而跳到中间
      sessionStorage.removeItem(KEY_PREFIX + pathname)
      return
    }
    sessionStorage.setItem(KEY_PREFIX + pathname, String(top))
  } catch {
    /* sessionStorage 不可用时静默降级 */
  }
}

/**
 * 提交「最后已知位置」到存储。
 *
 * 用于路由切换的 cleanup —— 此时不能读 DOM（已换成新页面），
 * 只能把滚动过程中记录的值落盘。
 */
export function commitScroll(pathname: string): void {
  const top = lastKnown.get(pathname) ?? 0
  try {
    if (top < MIN_RECORD) {
      sessionStorage.removeItem(KEY_PREFIX + pathname)
      return
    }
    sessionStorage.setItem(KEY_PREFIX + pathname, String(top))
  } catch {
    /* 忽略 */
  }
}

/** 读取指定路由保存的滚动位置（无记录返回 0） */
export function readScroll(pathname: string): number {
  try {
    const raw = sessionStorage.getItem(KEY_PREFIX + pathname)
    if (!raw) return 0
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}

/**
 * 恢复滚动位置。
 *
 * 用 requestAnimationFrame 等一帧再设，确保目标页面已经完成首次渲染
 * （否则容器高度还是 0，scrollTop 设不进去）。
 * 内容还没加载完时（scrollHeight 不足）最多重试几次，超时放弃。
 */
export function restoreScroll(pathname: string, retries = 12): void {
  const target = readScroll(pathname)
  if (target <= 0) return

  let attempts = 0
  const tryRestore = (): void => {
    const el = getScroller()
    if (!el) return
    // 内容还不够高（列表还在加载）→ 继续等
    if (el.scrollHeight - el.clientHeight < target && attempts < retries) {
      attempts += 1
      requestAnimationFrame(tryRestore)
      return
    }
    el.scrollTop = target
  }
  requestAnimationFrame(tryRestore)
}

/** 清除某个路由的记录（例如列表被主动刷新后） */
export function clearScroll(pathname: string): void {
  try {
    sessionStorage.removeItem(KEY_PREFIX + pathname)
  } catch {
    /* 忽略 */
  }
}
