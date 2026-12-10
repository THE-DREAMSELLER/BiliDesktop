/**
 * B 站官方表情包。
 *
 * 弹幕里的表情在协议里是纯文本标记，形如「[狗头]」「[大笑]」「[妙啊]」，
 * 原样显示就是一串带方括号的汉字，很出戏。这里把它们映射成官方表情图片。
 *
 * 三个来源：
 *  1. 直播表情包 GetEmoticons —— 主播自己的表情包（需登录，直播间专用）
 *  2. 通用表情包 emote/user/panel/web —— 全站表情（评论/动态/弹幕通用）
 *  3. 静态兜底 —— 上面两个都拿不到时，至少认识最常见的几个
 *
 * 表情以「文本标记 → 图片 URL」的映射表形式缓存，渲染层按需查表。
 * 缓存有 TTL：表情包会随主播/活动变化，但变化很慢，1 小时足够。
 */
import { getCookieHeader } from './http'
import type { EmoteMap } from '../../shared/types'

const LIVE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 缓存有效期：表情包变化很慢，1 小时刷新一次足够 */
const CACHE_TTL = 60 * 60 * 1000

interface CacheEntry {
  map: EmoteMap
  at: number
}

/** 按 roomId 缓存（直播表情包和房间绑定）；0 表示通用表情 */
const cache = new Map<number, CacheEntry>()

/** 并发去重：同一房间同时多次请求只打一次接口 */
const inflight = new Map<number, Promise<EmoteMap>>()

/**
 * 兜底表情。
 *
 * 为什么需要：未登录时直播表情接口返回 -101、通用接口返回 packages: null，
 * 拿不到任何官方表情。内置几个最常用的，保证未登录时也有基本表情可用。
 *
 * 两条铁律（都是踩坑换来的）：
 *  1. 优先级必须低于接口数据 —— 兜底只在接口没返回该 key 时生效
 *  2. 每条都必须**实测能加载**。曾经凭印象编了个 [狗头] 的假 URL，
 *     结果它盖住了接口返回的真实地址，反而让表情显示不出来。
 *     而且 B 站的表情标记是 [doge] 不是 [狗头]，编的 key 根本不会命中。
 *
 * 以下 URL 均为 2026-12 实测可用的 B 站官方 CDN 地址。
 */
const FALLBACK: EmoteMap = {
  '[妙啊]': 'https://i0.hdslb.com/bfs/emote/b4cb77159d58614a9b787b91b1cd22a81f383535.png@48w_48h.png',
  '[大笑]': 'https://i0.hdslb.com/bfs/live/e2589d086df0db8a7b5ca2b1273c02d31d4433d4.png@48w_48h.png',
  '[笑哭]': 'https://i0.hdslb.com/bfs/live/c5436c6806c32b28d471bb23d42f0f8f164a187a.png@48w_48h.png',
  '[吃瓜]': 'https://i0.hdslb.com/bfs/live/ffb53c252b085d042173379ac724694ce3196194.png@48w_48h.png',
  '[滑稽]': 'https://i0.hdslb.com/bfs/live/8600b2597e3731ef0e5ea983.png@48w_48h.png',
  '[打call]': 'https://i0.hdslb.com/bfs/live/ab5b0e4f8931953e649e9975.png@48w_48h.png',
  '[doge]': 'https://i0.hdslb.com/bfs/emote/3087d273a78ccaff4bb1e9972e2ba2a7583c9f11.png@48w_48h.png'
}

/** 直播表情包接口的原始结构 */
interface RawLiveEmote {
  emoji?: string
  descript?: string
  url?: string
  emoticon_unique?: string
}
interface RawLiveEmotePkg {
  pkg_name?: string
  emoticons?: RawLiveEmote[]
}

/** 通用表情包接口的原始结构 */
interface RawGeneralEmote {
  text?: string
  url?: string
  emote_unique?: string
}
interface RawGeneralPkg {
  text?: string
  emote?: RawGeneralEmote[]
}

/**
 * 归一化表情 URL。
 *
 * B 站 CDN 的图片有大小后缀（如 @48w_48h.png），弹幕里用小的就行，
 * 不然一张 200×200 的图会把一行弹幕撑得很高。
 * 同时统一补 https: 前缀（部分接口返回 //i0.hdslb.com/...）。
 */
function normalizeEmoteUrl(url: string | undefined, size = 48): string | null {
  if (!url) return null
  let u = url.trim()
  if (!u) return null
  if (u.startsWith('//')) u = `https:${u}`
  else if (u.startsWith('http://')) u = `https://${u.slice(7)}`
  else if (!u.startsWith('https://')) return null
  // 已有 @ 后缀的先剥掉，再按需要加
  u = u.replace(/@[^/]*$/, '')

  /* 过滤明显无效的占位 URL。
   *
   * B 站接口里偶尔会返回哈希全是重复字符的地址（如
   * `9e3b1e2d5c1c3e3e3e3e3e3e3e3e3e3e3e3e3e3e.png`，中间一大串 3e3e3e），
   * 这种是填充值，实际请求必然 404。留着它会让对应表情永远显示不出来，
   * 还会在控制台刷一堆图片加载失败。 */
  const hash = /\/([0-9a-f]{20,})\.(?:png|jpg|jpeg|gif|webp)$/i.exec(u)?.[1]
  if (hash) {
    // 检测连续重复的 2 字符片段超过 5 次，基本可以判定是填充
    if (/([0-9a-f]{2})\1{5,}/i.test(hash)) return null
  }

  if (size > 0 && /\.(png|jpg|jpeg|gif|webp)$/i.test(u)) {
    u = `${u}@${size}w_${size}h.png`
  }
  return u
}

/** 拉直播间的专属表情包（需要登录） */
async function fetchLiveEmoticons(roomId: number): Promise<EmoteMap> {
  const map: EmoteMap = {}
  if (!roomId) return map
  const cookie = await getCookieHeader()
  const url = `https://api.live.bilibili.com/xlive/web-ucenter/v2/emoticon/GetEmoticons?platform=pc&room_id=${roomId}`
  const res = await fetch(url, {
    headers: {
      'User-Agent': LIVE_UA,
      Referer: 'https://live.bilibili.com/',
      Origin: 'https://live.bilibili.com',
      ...(cookie ? { Cookie: cookie } : {})
    }
  })
  const json = (await res.json()) as { code: number; data?: { data?: RawLiveEmotePkg[] } }
  if (json.code !== 0) return map

  for (const pkg of json.data?.data ?? []) {
    for (const e of pkg.emoticons ?? []) {
      // descript 是弹幕里出现的文本标记，如「[妙啊]」；emoji 是实际字符（部分表情）
      const key = (e.descript || e.emoji || '').trim()
      const u = normalizeEmoteUrl(e.url)
      if (key && u && key.startsWith('[')) map[key] = u
    }
  }
  return map
}

/** 拉全站通用表情包 */
async function fetchGeneralEmoticons(): Promise<EmoteMap> {
  const map: EmoteMap = {}
  const cookie = await getCookieHeader()
  const res = await fetch('https://api.bilibili.com/x/emote/user/panel/web?business=reply', {
    headers: {
      'User-Agent': LIVE_UA,
      Referer: 'https://www.bilibili.com/',
      ...(cookie ? { Cookie: cookie } : {})
    }
  })
  const json = (await res.json()) as { code: number; data?: { packages?: RawGeneralPkg[] } }
  if (json.code !== 0) return map

  for (const pkg of json.data?.packages ?? []) {
    for (const e of pkg.emote ?? []) {
      const key = (e.text ?? '').trim()
      const u = normalizeEmoteUrl(e.url)
      if (key && u && key.startsWith('[')) map[key] = u
    }
  }
  return map
}

/**
 * 获取表情映射表。
 *
 * 优先级：直播间专属 > 全站通用 > 内置兜底。
 * 任一来源失败都不抛错 —— 表情显示不出来只是降级成文字，不该影响弹幕本身。
 */
export async function fetchEmotes(roomId = 0): Promise<EmoteMap> {
  const key = roomId > 0 ? roomId : 0
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.map

  const running = inflight.get(key)
  if (running) return running

  const task = (async (): Promise<EmoteMap> => {
    const [live, general] = await Promise.all([
      fetchLiveEmoticons(key).catch(() => ({}) as EmoteMap),
      fetchGeneralEmoticons().catch(() => ({}) as EmoteMap)
    ])
    // 合并顺序决定优先级：后面的覆盖前面的
    const merged: EmoteMap = { ...FALLBACK, ...general, ...live }
    cache.set(key, { map: merged, at: Date.now() })
    return merged
  })()

  inflight.set(key, task)
  try {
    return await task
  } finally {
    inflight.delete(key)
  }
}

/** 清空缓存（切房间/重新登录时用） */
export function clearEmoteCache(): void {
  cache.clear()
  inflight.clear()
}
