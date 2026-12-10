/**
 * 前端工具函数：格式化、请求封装、WBI 无关的通用逻辑
 */
import type { IpcResult } from '../../../preload/index'

/** 秒数转 mm:ss / hh:mm:ss */
export function formatDuration(seconds: number): string {
  if (!seconds || seconds < 0) return '00:00'
  const s = Math.floor(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

/** 播放量格式化：12345 -> 1.2万 */
export function formatCount(num: number): string {
  if (!num && num !== 0) return '-'
  if (num >= 100000000) return `${(num / 100000000).toFixed(1)}亿`
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`
  return String(num)
}

/**
 * 精确计数：不缩写，带千分位。
 *
 * 为什么需要它：视频页的点赞/投币/收藏数用 formatCount 会缩写成
 * 「300.0万」。用户自己点赞后数字 +1，但 300.0万 四舍五入还是
 * 300.0万 —— 看起来完全没变，用户会以为没点上。
 *
 * 所以在用户「刚操作过」的那一项上改用精确显示，让变化可见：
 *   300.0万 → 3,000,318
 * 虽然更长，但这是用户主动操作的反馈，值得占这点宽度。
 */
export function formatExact(num: number): string {
  if (!num && num !== 0) return '-'
  return Math.max(0, Math.floor(num)).toLocaleString('en-US')
}

/** 相对时间：3分钟前 / 昨天 / 2024-05-01 */
export function formatRelativeTime(timestamp: number): string {
  if (!timestamp) return ''
  const now = Date.now()
  const ts = timestamp < 1e12 ? timestamp * 1000 : timestamp
  const diff = Math.floor((now - ts) / 1000)

  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`
  if (diff < 86400 * 2) return '昨天'
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}天前`

  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 文件大小格式化 */
export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

/** 速度格式化 */
export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec < 0) return '0 B/s'
  return `${formatBytes(bytesPerSec)}/s`
}

/**
 * 解包主进程返回结果；失败时抛出带可读信息的 Error
 */
export function unwrap<T>(res: IpcResult<T>): T {
  if (res.ok) return res.data
  const err = new Error(res.error) as Error & { code?: number }
  err.code = res.code
  throw err
}

/** 图片地址：补齐协议、升级到 https 并追加 B 站图片处理参数 */
export function imageUrl(url: string, width = 320): string {
  if (!url) return ''
  let u = normalize(url)
  if (u.includes('@')) u = u.split('@')[0]
  const sep = u.includes('?') ? '&' : '?'
  return `${u}${sep}@${width}w_1e_1c.webp`
}

/** 用户头像（圆形裁剪） */
export function avatarUrl(url: string, size = 96): string {
  if (!url) return ''
  let u = normalize(url)
  if (u.includes('@')) u = u.split('@')[0]
  return `${u}@${size}w_${size}h_1c.webp`
}

/**
 * 规整图片 URL：
 *  - 补 `//` 为 https:
 *  - 把 http: 升级为 https:（B 站 CDN 全站支持 https，避免 CSP 与混合内容问题）
 */
function normalize(url: string): string {
  let u = url.trim()
  if (u.startsWith('//')) u = `https:${u}`
  if (u.startsWith('http://')) u = `https://${u.slice(7)}`
  return u
}

/** 生成简短稳定的 key */
export function stableKey(...parts: (string | number)[]): string {
  return parts.join('_')
}

/**
 * 把「用户的画质偏好」解析成「该视频实际应播放的清晰度」。
 *
 * ## 为什么需要这个函数
 *
 * B 站 playurl 接口的 `qn` 参数**实际上被忽略**：无论传 127/120/80/64，
 * 返回的 `dash.video` 数组都包含该视频的全部可用画质（实测同一视频
 * 传 qn=127 和 qn=64 返回完全相同的 12 条流）。
 * 所以「播哪个画质」完全由前端从 videos 数组里挑，挑错了就降级。
 *
 * ## 修掉的两个 bug
 *
 * 1. **降级锁定**：旧逻辑 `actual = hasQn ? qn : videos[0].id`，
 *    然后把 `actual` 存回 quality state，下一次又拿这个 actual 当 qn。
 *    一旦播到一个最高只有 720P 的视频，quality 就被写成 64，
 *    之后所有 4K 视频都只播 720P（实测：720P 视频后播 2160P 视频，
 *    实际只有 1280x720）。
 *
 * 2. **「最高」被当成具体值**：偏好 127 在 videos 里永远不存在
 *    （真实 id 是 120/116/112/80...），所以 hasQn 恒为 false，
 *    只能退回 videos[0]，看起来"碰巧"对，但会被上一条污染。
 *
 * ## 正确逻辑
 *
 * 始终从**用户偏好**出发（而不是上次实际值）：
 *   - 偏好 127（最高）→ 直接取该视频 videos[0]（已按 id 降序排序）
 *   - 偏好具体值 qn  → 取 ≤ qn 的最高可用画质；若一个都没有才取 videos[0]
 *
 * 注意 videos 已在主进程按「清晰度 id 降序 + H.264 优先 + 码率」排好，
 * 所以 videos[0] 就是该视频可播的最高画质。
 */
export function resolveQuality(preferQuality: number, videos: { id: number }[]): number {
  if (!videos?.length) return preferQuality
  // 「最高」或未设置：直接取该视频可播的最高画质
  if (!preferQuality || preferQuality >= 127) return videos[0].id
  // 具体偏好：找 ≤ 偏好的最高可用画质（避免用户要 1080P 却播 4K 浪费带宽）
  let best: number | null = null
  for (const v of videos) {
    if (v.id <= preferQuality && (best === null || v.id > best)) best = v.id
  }
  // 该视频没有 ≤ 偏好的画质（例如用户要 480P 但视频最低就是 720P）→ 取最低可用
  if (best === null) {
    best = videos.reduce((min, v) => (v.id < min ? v.id : min), videos[0].id)
  }
  return best
}

/**
 * 从 PlayInfo 构建清晰度选项。
 *
 * 优先使用接口返回的 supportFormats.new_description（如 "1080P 高清"、
 * "1080P60 高帧率"、"1080P+ 高码率"），避免仅凭高度生成标签时
 * 出现多个 "1080P 高清" 重名。
 *
 * 同时把 needVip 带出去，让菜单能标注「大会员」角标 —— 用户点击前
 * 就知道这个画质需要会员，比点了之后才发现被降级体验更好。
 */
export function buildQualities(
  playInfo: {
    videos: { id: number; height?: number }[]
    supportFormats?: { quality: number; new_description: string; needVip?: boolean }[]
  } | null
): { quality: number; label: string; needVip?: boolean }[] {
  if (!playInfo) return []
  const labelMap = new Map<number, string>()
  const vipMap = new Map<number, boolean>()
  for (const f of playInfo.supportFormats ?? []) {
    if (f?.quality != null && f.new_description) labelMap.set(f.quality, f.new_description)
    if (f?.quality != null) vipMap.set(f.quality, Boolean(f.needVip))
  }

  const seen = new Set<number>()
  const out: { quality: number; label: string; needVip?: boolean }[] = []
  for (const v of playInfo.videos) {
    if (seen.has(v.id)) continue
    seen.add(v.id)
    const fromApi = labelMap.get(v.id)
    const h = v.height ?? 0
    const fallback = h >= 2160 ? '4K' : h >= 1080 ? `${h}P` : `${h || v.id}P`
    out.push({ quality: v.id, label: fromApi || fallback, needVip: vipMap.get(v.id) })
  }
  return out
}
