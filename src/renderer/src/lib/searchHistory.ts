/**
 * 搜索历史本地存储。
 *
 * 为什么用 localStorage 而不是 settings：
 *   搜索历史是「高频写、纯本地、丢了也无所谓」的数据，而 settings 每次
 *   修改都会走 IPC + 落盘（虽然已做 250ms 合并），没必要为它引入
 *   设置项和迁移逻辑。localStorage 读写同步、零 IPC 开销。
 *
 * 容量策略：最多保留 20 条，重复搜索会提到最前（去重），
 * 超出时丢弃最旧的。空字符串和纯空白不入库。
 */

const STORAGE_KEY = 'bili:search-history'
const MAX_ITEMS = 20

/** 读取搜索历史（最新的在前） */
export function getSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // 过滤掉非字符串和空值，防止历史数据格式异常导致渲染报错
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
  } catch {
    return []
  }
}

/** 记录一次搜索（去重 + 提到最前 + 限制条数） */
export function addSearchHistory(keyword: string): void {
  const k = keyword.trim()
  if (!k) return
  try {
    const list = getSearchHistory().filter((x) => x !== k)
    list.unshift(k)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_ITEMS)))
  } catch {
    /* localStorage 不可用（隐私模式等）时静默降级 */
  }
}

/** 删除单条历史 */
export function removeSearchHistory(keyword: string): void {
  try {
    const list = getSearchHistory().filter((x) => x !== keyword)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* 忽略 */
  }
}

/** 清空全部历史 */
export function clearSearchHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* 忽略 */
  }
}
