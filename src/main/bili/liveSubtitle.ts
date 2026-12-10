/**
 * 直播 AI 字幕。
 *
 * 现状（实测结论，2026-12）：
 *   B 站**没有公开**直播 AI 字幕的 HTTP 接口。官方客户端的实时字幕走的是
 *   内部长连接，端点未在 api.live.bilibili.com 的公开路径下暴露 ——
 *   实测 `/xlive/app-room/v1/subtitle/*`、`/xlive/web-room/v1/subtitle/*`
 *   全部返回 404。
 *
 * 所以这里的策略是「**先试官方，试不到就明确告诉用户**」：
 *   1. 依次探测若干个候选端点（带登录 Cookie），哪个能返回字幕就用哪个；
 *   2. 全部失败时返回 `supported: false`，由界面提示
 *      「该直播间暂无官方 AI 字幕」，而不是假装能用。
 *
 * 为什么保留探测逻辑而不是直接写死「不支持」：
 *   这类接口随时可能上线/变更。把候选路径集中在这里，将来只需加一行，
 *   不用改界面代码。
 */

import { getCookieHeader } from './http'

/** 一条字幕 */
export interface LiveSubtitleCue {
  /** 开始时间（秒，相对直播流） */
  from: number
  /** 结束时间 */
  to: number
  /** 文本 */
  text: string
  /** 是否为翻译后的文本（原文 + 译文分开时用） */
  translated?: boolean
}

export interface LiveSubtitleResult {
  /** 官方是否提供该房间的字幕 */
  supported: boolean
  /** 语言代码，如 zh-CN / en-US */
  lang?: string
  /** 语言显示名 */
  langDoc?: string
  /** 字幕内容 */
  cues: LiveSubtitleCue[]
  /** 不支持时的原因（给用户看） */
  reason?: string
}

/**
 * 候选端点。
 *
 * 每个都是「路径 + 解析函数」。解析函数返回 null 表示这个端点的
 * 响应格式不认识，继续试下一个。
 */
const CANDIDATES: {
  name: string
  build: (roomId: number) => string
  parse: (json: unknown) => { lang?: string; langDoc?: string; cues: LiveSubtitleCue[] } | null
}[] = [
  {
    name: 'app-room subtitle config',
    build: (id) =>
      `https://api.live.bilibili.com/xlive/app-room/v1/subtitle/getSubtitleConfig?room_id=${id}`,
    parse: parseGenericSubtitle
  },
  {
    name: 'web-room subtitle',
    build: (id) =>
      `https://api.live.bilibili.com/xlive/web-room/v1/subtitle/getSubtitle?room_id=${id}`,
    parse: parseGenericSubtitle
  },
  {
    name: 'room subtitle list',
    build: (id) => `https://api.live.bilibili.com/room/v1/Room/getSubtitleList?room_id=${id}`,
    parse: parseGenericSubtitle
  }
]

/**
 * 通用解析：兼容几种常见字幕 JSON 形状。
 *
 * 已知形状：
 *   { data: { body: [{ from, to, content }] } }        —— 点播字幕格式
 *   { data: { subtitles: [{ from, to, text }] } }
 *   { data: [{ start_time, end_time, content }] }      —— 直播时间轴格式
 */
function parseGenericSubtitle(
  json: unknown
): { lang?: string; langDoc?: string; cues: LiveSubtitleCue[] } | null {
  const root = json as Record<string, unknown>
  if (!root || typeof root !== 'object') return null
  if (root.code !== undefined && Number(root.code) !== 0) return null

  const data = root.data as Record<string, unknown> | unknown[] | undefined
  if (!data) return null

  const lang = typeof (root.data as Record<string, unknown>)?.lan === 'string'
    ? String((root.data as Record<string, unknown>).lan)
    : undefined
  const langDoc = typeof (root.data as Record<string, unknown>)?.lan_doc === 'string'
    ? String((root.data as Record<string, unknown>).lan_doc)
    : undefined

  let arr: unknown[] | null = null
  if (Array.isArray(data)) arr = data
  else if (Array.isArray((data as Record<string, unknown>).body)) {
    arr = (data as Record<string, unknown>).body as unknown[]
  } else if (Array.isArray((data as Record<string, unknown>).subtitles)) {
    arr = (data as Record<string, unknown>).subtitles as unknown[]
  } else if (Array.isArray((data as Record<string, unknown>).list)) {
    arr = (data as Record<string, unknown>).list as unknown[]
  }
  if (!arr || arr.length === 0) return null

  const cues: LiveSubtitleCue[] = []
  for (const raw of arr) {
    const it = raw as Record<string, unknown>
    const from = num(it.from ?? it.start_time ?? it.start ?? it.st)
    const to = num(it.to ?? it.end_time ?? it.end ?? it.et)
    const text = str(it.content ?? it.text ?? it.msg)
    if (from == null || !text) continue
    cues.push({
      from,
      to: to ?? from + 3,
      text,
      translated: Boolean(it.translated)
    })
  }
  if (cues.length === 0) return null
  cues.sort((a, b) => a.from - b.from)
  return { lang, langDoc, cues }
}

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/**
 * 尝试获取某个直播间的官方 AI 字幕。
 *
 * 失败/不支持都会返回结构化结果，不抛异常 —— 调用方据此决定
 * 是显示字幕还是提示「暂无字幕」。
 */
export async function fetchLiveSubtitle(roomId: number): Promise<LiveSubtitleResult> {
  if (!roomId || roomId <= 0) {
    return { supported: false, cues: [], reason: '房间号无效' }
  }

  const cookie = await getCookieHeader()
  let lastErr = ''

  for (const cand of CANDIDATES) {
    const url = cand.build(roomId)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Referer: `https://live.bilibili.com/${roomId}`,
          Origin: 'https://live.bilibili.com',
          Accept: 'application/json',
          ...(cookie ? { Cookie: cookie } : {})
        }
      })
      if (res.status === 404) continue
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`
        continue
      }
      const json = (await res.json()) as unknown
      const parsed = cand.parse(json)
      if (parsed) {
        return {
          supported: true,
          lang: parsed.lang,
          langDoc: parsed.langDoc,
          cues: parsed.cues
        }
      }
    } catch (err) {
      lastErr = (err as Error)?.message || '请求失败'
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    supported: false,
    cues: [],
    reason: lastErr
      ? `该直播间暂无官方 AI 字幕（${lastErr}）`
      : '该直播间暂无官方 AI 字幕'
  }
}
