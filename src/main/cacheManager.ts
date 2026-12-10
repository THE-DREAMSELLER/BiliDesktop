/**
 * 缓存管理：统计占用、一键清理。
 *
 * ## 为什么要做这个
 *
 * 客户端看视频会产生三类缓存，而且**只增不减**：
 *   1. 图片缓存（封面、头像）—— Chromium HTTP cache，几十 MB 到几百 MB
 *   2. 视频片段缓存 —— 拖动进度条时产生的临时数据
 *   3. 代码缓存 / GPU 缓存 —— 体积小但会随版本累积
 *
 * 原来没有任何查看或清理入口。用户只会发现「C 盘越来越小」，
 * 但不知道该删什么，甚至不敢删（怕丢登录态）。
 *
 * ## 边界：只清缓存，不动登录态
 *
 * `session.clearCache()` 只清 HTTP 缓存，**不影响 Cookie、localStorage、
 * 用户设置**。登录态不会掉。这一点很重要 —— 很多用户不敢点「清理」
 * 就是怕重新登录。
 *
 * 会额外调用一次 `clearStorageData()`，但只传 `shadercache` /
 * `cachestorage` / `serviceworkers` 这三类，**不包含 `cookies`**，
 * 所以登录态同样不会被清掉。
 */

import { session } from 'electron'
import type { CacheSize } from '../shared/types'

/**
 * 统计缓存占用。
 *
 * Electron 没有直接查询缓存大小的 API，`getCacheSize()` 返回的是
 * Chromium 内部的统计单位（不是精确字节），但它对「大概多大」够用。
 * 拿不到时返回 0，界面上显示「未知」而不是报错。
 */
export async function getCacheSize(): Promise<CacheSize> {
  let web = 0
  try {
    web = await session.defaultSession.getCacheSize()
  } catch {
    /* 某些平台/版本上不可用，忽略 */
  }
  return { web, total: web }
}

/**
 * 清空缓存。
 *
 * 只清 HTTP 缓存和代码缓存，保留 Cookie / localStorage / IndexedDB，
 * 所以**不会把用户登出**。
 */
export async function clearCache(): Promise<void> {
  const ses = session.defaultSession
  await ses.clearCache()
  /* 清掉可清理的存储（Service Worker、缓存存储、着色器缓存等）。
   *
   * 注意：不能传 'codecache' —— Electron 的 clearStorageData 不接受这个
   * 枚举值（会直接类型报错 / 运行时抛错）。HTTP 代码缓存由
   * clearCache() 覆盖，这里只需要清掉会随版本堆积的另外几类。 */
  await ses.clearStorageData({
    storages: ['shadercache', 'cachestorage', 'serviceworkers']
  })
}
