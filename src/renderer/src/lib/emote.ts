/**
 * 弹幕文本渲染：把「[狗头]」这类表情标记替换成官方表情图片。
 *
 * 为什么单独抽一个模块：侧栏（DOM）和飘屏（canvas）都要用，
 * 而且两边的解析规则必须完全一致 —— 否则同一条弹幕在侧栏和画面上
 * 显示的表情可能不一样。
 *
 * 解析规则：按「[非空白字符]」切分。表情标记的文本形如「[狗头]」，
 * 里面不会再有空格，所以这个正则够用，也不会误伤普通的方括号文字。
 */

/** 文本片段：普通文字 或 表情 */
export type DanmakuSegment =
  | { kind: 'text'; value: string }
  | { kind: 'emote'; key: string; url: string }

/** 匹配表情标记，如 [狗头]、[大笑]、[妙啊] */
const EMOTE_RE = /\[[^\[\]\s]{1,12}\]/g

/**
 * 把弹幕文本切成「文字 / 表情」片段序列。
 *
 * 没有命中任何表情时返回单个 text 片段，调用方可据此走快速路径
 * （canvas 里纯文本比逐段测量快得多）。
 */
export function splitDanmaku(text: string, emotes: Record<string, string> | null | undefined): DanmakuSegment[] {
  if (!text) return []
  if (!emotes) return [{ kind: 'text', value: text }]

  const out: DanmakuSegment[] = []
  let last = 0
  EMOTE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = EMOTE_RE.exec(text)) !== null) {
    const key = m[0]
    const url = emotes[key]
    if (!url) continue // 不认识的表情标记，保持原文字
    if (m.index > last) out.push({ kind: 'text', value: text.slice(last, m.index) })
    out.push({ kind: 'emote', key, url })
    last = m.index + key.length
  }
  if (last === 0) return [{ kind: 'text', value: text }]
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) })
  return out
}

/** 这条弹幕是否含可显示的表情（用于决定是否走图文混排路径） */
export function hasEmote(text: string, emotes: Record<string, string> | null | undefined): boolean {
  if (!emotes || !text) return false
  EMOTE_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = EMOTE_RE.exec(text)) !== null) {
    if (emotes[m[0]]) return true
  }
  return false
}

/* ============================ 图片预加载 ============================ */

/**
 * 表情图片缓存。
 *
 * 弹幕是高频渲染的：一条弹幕飘过去要重绘几十次，每次 drawImage 都
 * new Image() 会卡死。所以全局缓存 Image 对象，加载完就复用。
 *
 * 关键：只缓存「加载完成」的图片。加载中/失败的返回 null，调用方
 * 退回显示文字 —— 这样不会出现一段空白，也不会反复重试卡住渲染。
 */
const imageCache = new Map<string, HTMLImageElement>()
const loading = new Set<string>()
const failed = new Set<string>()

/** 表情图在弹幕里的显示尺寸（相对字号的倍数） */
export const EMOTE_SIZE_RATIO = 1.45

/**
 * 取已加载好的表情图片；没加载好就返回 null 并异步开始加载。
 *
 * 注意这里不返回 Promise：canvas 的绘制是同步的，等不了异步。
 * 第一帧先显示文字，图加载好后下一帧自然就变成图片了（几十毫秒）。
 */
export function getEmoteImage(url: string): HTMLImageElement | null {
  const hit = imageCache.get(url)
  if (hit) return hit
  if (failed.has(url)) return null
  if (loading.has(url)) return null

  loading.add(url)
  const img = new Image()
  /* 关键：必须设置 crossOrigin，否则图片会**污染 canvas**。
   *
   * 踩过的坑：表情图来自 i0.hdslb.com，和页面不同源。不声明 crossOrigin
   * 时浏览器把图当「不可信内容」，一旦 drawImage 到 canvas 上，整个画布
   * 就被标记为 tainted —— 之后任何 getImageData / toDataURL 都抛
   * SecurityError。这不只是测试脚本受影响，画布本身的可读写能力也废了。
   *
   * 设成 anonymous 后浏览器用 CORS 方式请求，B 站 CDN 会返回
   * Access-Control-Allow-Origin，画布就不会被污染。
   *
   * referrerPolicy 单独设：B 站 CDN 有防盗链，不带 Referer 更稳。 */
  img.crossOrigin = 'anonymous'
  img.referrerPolicy = 'no-referrer'
  img.onload = () => {
    loading.delete(url)
    imageCache.set(url, img)
  }
  img.onerror = () => {
    loading.delete(url)
    failed.add(url)
  }
  img.src = url
  return null
}

/** 预热一批表情图（进直播间时调用，避免前几条弹幕显示成文字） */
export function preloadEmotes(urls: string[]): void {
  for (const u of urls) getEmoteImage(u)
}

/** 清空图片缓存（切房间时不必清，表情图是公共资源；仅在内存吃紧时用） */
export function clearEmoteImages(): void {
  imageCache.clear()
  loading.clear()
  failed.clear()
}
