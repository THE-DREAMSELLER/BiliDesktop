/**
 * 无限滚动哨兵：把 IntersectionObserver 的 root 指向真正的滚动祖先。
 *
 * 背景：Layout 的内容区 `.content` 是 `overflow-y: auto` 的独立滚动容器，
 * 而 IntersectionObserver 默认以 viewport 为 root。当页面被包在内部滚动
 * 容器里时，哨兵元素相对 viewport 的交叉状态是失真的（哨兵始终在
 * viewport 之外或始终在内），导致「滚动到底部不触发加载更多」。
 *
 * 这里从哨兵向上查找第一个真正可滚动的祖先作为 root，找不到时退回 viewport。
 */
import { useEffect, type RefObject } from 'react'

/** 向上查找第一个可滚动的祖先元素 */
export function findScrollParent(node: HTMLElement | null): Element | null {
  let cur = node?.parentElement ?? null
  while (cur) {
    const oy = getComputedStyle(cur).overflowY
    if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight) return cur
    cur = cur.parentElement
  }
  return null
}

/**
 * 观察哨兵元素，进入视口时调用 onReach。
 *
 * @param sentinelRef 哨兵元素引用
 * @param onReach     进入视口时的回调
 * @param enabled     是否启用（false 时不观察，例如已没有更多数据）
 * @param rootMargin  提前触发距离
 */
export function useInfiniteScroll(
  sentinelRef: RefObject<HTMLElement>,
  onReach: () => void,
  enabled = true,
  rootMargin = '300px'
): void {
  useEffect(() => {
    if (!enabled) return
    const el = sentinelRef.current
    if (!el) return
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onReach()
      },
      { root: findScrollParent(el), rootMargin }
    )
    ob.observe(el)
    return () => ob.disconnect()
  }, [sentinelRef, onReach, enabled, rootMargin])
}

/**
 * 把主内容区滚回顶部。
 *
 * 为什么不能用 window.scrollTo：Layout 的 `.content` 是
 * `overflow-y: auto` 的独立滚动容器，window 本身不滚动，
 * 所以 `window.scrollTo({top:0})` 是**空操作** ——
 * 用户在第 5 页底部点「下一页」，列表换了内容但仍停在底部，
 * 看起来像「没反应 / 还是旧内容」。
 */
export function scrollContentToTop(smooth = true): void {
  const el = document.querySelector<HTMLElement>('[class*="content"]')
  if (!el) {
    window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' })
    return
  }
  el.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' })
}