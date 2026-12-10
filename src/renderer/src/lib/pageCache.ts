/**
 * 页面数据缓存（渲染进程，模块级）。
 *
 * ## 解决什么问题
 *
 * 除了首页和动态，其他页面（热门排行、分区、搜索、历史、收藏…）
 * 每次进入都会重新请求。表现就是：
 *
 *   热门排行翻到第 5 页 → 点进视频 → 返回 → 列表重置回第 1 页，
 *   中间还要闪一下骨架屏。
 *
 * 滚动位置虽然由 `scrollMemory` 恢复了，但列表内容已经是空的，
 * 恢复到那个位置也没意义。
 *
 * ## 设计取舍
 *
 * **为什么不用 SWR / react-query**：这两个库加起来 20KB+，而我们只需要
 * 「缓存 + 过期时间 + 手动失效」三件事，几十行就够。引入依赖反而增加
 * 打包体积和心智负担。
 *
 * **为什么要有过期时间**：缓存永不过期的话，看完视频回到「观看历史」
 * 会看不到刚看的那条。所以每个调用点自己传 TTL，按数据变化速度区分：
 *   - 热门/分区/搜索：5 分钟（内容本身变化慢）
 *   - 历史/收藏/稍后再看：60 秒（用户操作会立刻改变它）
 *
 * **为什么支持 stale-while-revalidate**：命中缓存但已过期时，
 * 先显示旧数据（不闪骨架屏），同时后台静默刷新。用户感知是
 * 「秒开，内容稍后自己更新」，比「空白 → 骨架屏 → 内容」好得多。
 */

/** 缓存条目 */
interface Entry {
  /** 缓存的数据本体 */
  data: unknown
  /** 写入时间戳（ms） */
  at: number
}

/**
 * 缓存容量上限。
 *
 * 每个条目可能是几十条视频数据（约几十 KB），40 条上限足够覆盖
 * 一个用户正常浏览的所有页面 + 几页分页，同时避免无限增长。
 * 超出后按「最久未使用」淘汰（Map 的插入顺序天然就是 LRU 的基础）。
 */
const MAX_ENTRIES = 40

const store = new Map<string, Entry>()

/** 读取结果 */
export interface CachedResult<T> {
  data: T
  /** 是否已过期（过期时数据仍可先用，同时应在后台重新拉取） */
  stale: boolean
}

/**
 * 读缓存。
 *
 * @param key       缓存键，建议用 `页面:参数` 形式，例如 `popular:1`
 * @param ttlMs     过期时间（毫秒）。超过则 `stale: true`
 * @returns 没命中返回 undefined
 */
export function readCache<T>(key: string, ttlMs = 5 * 60 * 1000): CachedResult<T> | undefined {
  const entry = store.get(key)
  if (!entry) return undefined

  /* 命中后把它移到 Map 末尾，让「最近用过的」排在后面，
   * 淘汰时从头部删就相当于 LRU */
  store.delete(key)
  store.set(key, entry)

  return {
    data: entry.data as T,
    stale: Date.now() - entry.at > ttlMs
  }
}

/** 写缓存。超过容量上限时淘汰最久未使用的条目。 */
export function writeCache<T>(key: string, data: T): void {
  store.delete(key)
  store.set(key, { data, at: Date.now() })

  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next()
    if (oldest.done) break
    store.delete(oldest.value)
  }
}

/**
 * 清除指定前缀的缓存；不传参数则全清。
 *
 * 用在「用户做了会改变数据的操作」之后，例如：
 *   - 退出登录 → 全清（否则会看到上一个账号的收藏/历史）
 *   - 取消收藏 → 清 `favorites:`
 */
export function clearPageCache(keyPrefix?: string): void {
  if (!keyPrefix) {
    store.clear()
    return
  }
  for (const key of [...store.keys()]) {
    if (key.startsWith(keyPrefix)) store.delete(key)
  }
}

/** 当前缓存的条目数（设置页「缓存管理」展示用） */
export function pageCacheCount(): number {
  return store.size
}
