/**
 * B 站接口请求核心：统一处理 Cookie、Referer/UA、风控识别、WBI 签名。
 *
 * 所有请求都走主进程，因为：
 *  - 渲染进程直接访问会被 CORS 拦截；
 *  - B 站要求 Referer 为 bilibili.com，且 User-Agent 需为浏览器 UA，否则返回 -412 风控。
 */
import { signParams, getCachedMixinKey, hasMixinKey, updateMixinKey, clearMixinKey } from './wbi'
import { getCookieStore } from './cookie-store'

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const API_HOST = 'https://api.bilibili.com'
export const PASSPORT_HOST = 'https://passport.bilibili.com'

/** 业务错误：code 为 B 站返回码，-412 为风控 */
export class BiliApiError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message)
    this.name = 'BiliApiError'
  }
}

/** 是否已初始化 buvid 设备标识 */
let buvidEnsured = false

/**
 * 确保存在 buvid3/buvid4 Cookie。
 * B 站多数写操作（投币/点赞等）会校验设备标识，缺失时返回「账号异常」。
 */
export async function ensureBuvid(): Promise<void> {
  if (buvidEnsured) return
  const existing = await getLoginCookies()
  if (existing.buvid3) {
    buvidEnsured = true
    return
  }
  try {
    const res = await fetch(`${API_HOST}/x/frontend/finger/spi`, {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' }
    })
    const json = (await res.json()) as { data?: { b_3?: string; b_4?: string } }
    const b3 = json.data?.b_3
    const b4 = json.data?.b_4
    const expireAt = Math.floor(Date.now() / 1000) + 365 * 24 * 3600
    const store = getCookieStore()
    const base = {
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      httpOnly: false,
      expirationDate: expireAt
    }
    if (b3) await store.set({ ...base, name: 'buvid3', value: b3 })
    if (b4) await store.set({ ...base, name: 'buvid4', value: b4 })
    buvidEnsured = true
  } catch {
    /* 获取失败不阻塞请求 */
  }
}

/**
 * 写操作（投币/三连/收藏）需要的额外风控参数。
 *
 * B 站对「投币/三连/收藏」比「点赞」校验更严：除 csrf 外还会检查
 * buvid 家族 Cookie 与前端指纹参数，缺失时返回 -403「账号异常」或 -401「非法访问」。
 * 这里补齐网页端会带的几个字段。
 */
export async function getWriteExtras(): Promise<Record<string, string>> {
  await ensureBuvid()
  const c = await getLoginCookies()
  return {
    // 设备指纹（网页端由前端 JS 生成，这里用稳定占位值，避免为空）
    buvid: c.buvid3 ?? '',
    // 表情/播放器上下文，部分接口要求非空
    platform: 'web',
    // 站点来源标识
    web_location: '333.999'
  }
}

/**
 * Cookie 读取缓存。
 *
 * 每次 rawRequest 都会 await getCookieHeader()，而它内部是
 * session.defaultSession.cookies.get() —— 一次浏览器进程往返。
 * 一个 2 小时视频要拉 21 段弹幕，就是 21 次跨进程读取。
 *
 * Cookie 在应用生命周期内几乎不变，缓存 45 秒足够；
 * 登录/登出等写操作会主动失效（见 invalidateCookieCache）。
 */
const COOKIE_TTL_MS = 45_000
let cookieCache: { at: number; header: string; map: Record<string, string> } | null = null

/** 主动失效 Cookie 缓存（登录、登出、写入 Cookie 后调用） */
export function invalidateCookieCache(): void {
  cookieCache = null
}

async function loadCookies(): Promise<{ header: string; map: Record<string, string> }> {
  const now = Date.now()
  if (cookieCache && now - cookieCache.at < COOKIE_TTL_MS) {
    return { header: cookieCache.header, map: cookieCache.map }
  }
  const cookies = await getCookieStore().get('bilibili.com')
  const map: Record<string, string> = {}
  for (const c of cookies) map[c.name] = c.value
  const header = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
  cookieCache = { at: now, header, map }
  return { header, map }
}

/** 从 Cookie 存储中读取当前所有 Cookie，拼成请求头值 */
export async function getCookieHeader(): Promise<string> {
  await ensureBuvid()
  const { header } = await loadCookies()
  return header
}

/**
 * 读取关键登录态 Cookie
 */
export async function getLoginCookies(): Promise<Record<string, string>> {
  const { map } = await loadCookies()
  return map
}

/** 是否处于已登录状态（SESSDATA 存在且非空） */
export async function isLoggedIn(): Promise<boolean> {
  const c = await getLoginCookies()
  return Boolean(c.SESSDATA)
}

interface RequestOptions {
  /** 是否需要 WBI 签名 */
  wbi?: boolean
  /** 额外请求头 */
  headers?: Record<string, string>
  /** 超时毫秒 */
  timeout?: number
  /** 请求方式 */
  method?: 'GET' | 'POST'
  /** POST body（form 编码） */
  body?: Record<string, string | number>
  /**
   * 覆盖 API 域名。默认 https://api.bilibili.com。
   * 私信相关接口在 api.vc.bilibili.com 下，需要单独指定。
   */
  host?: string
  /** POST 正文按 JSON 发送（默认按表单） */
  jsonBody?: boolean
}

/** 带超时与重试的通用 GET 请求，返回解析后的 JSON */
async function rawRequest<T>(url: string, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeout ?? 15000)

  try {
    const cookie = await getCookieHeader()
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: 'application/json, text/plain, */*',
      ...opts.headers
    }
    if (cookie) headers.Cookie = cookie

    let body: string | undefined
    if (opts.method === 'POST' && opts.body) {
      /* jsonBody：按 JSON 发送而不是表单。
       *
       * B 站部分接口（如动态点赞 /x/dynamic/feed/dyn/thumb）要求
       * Content-Type: application/json + JSON 正文，同时 csrf 放在
       * URL 查询参数里。用表单发送会返回 4100001「参数错误」——
       * 这个错误码极具误导性，看起来像参数名写错，实际是编码方式不对。 */
      if (opts.jsonBody) {
        headers['Content-Type'] = 'application/json'
        body = JSON.stringify(opts.body)
      } else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
        body = new URLSearchParams(
          Object.entries(opts.body).map(([k, v]) => [k, String(v)])
        ).toString()
      }
    }

    let res: { status: number; text: string }
    const r = await fetch(url, { method: opts.method ?? 'GET', headers, body, signal: controller.signal })
    res = { status: r.status, text: await r.text() }

    if (res.status === 412) {
      throw new BiliApiError(-412, '请求被 B 站风控拦截，请稍后重试')
    }
    if (res.status !== 200 && res.status !== 0) {
      throw new BiliApiError(res.status, `网络请求失败：HTTP ${res.status}`)
    }

    try {
      return JSON.parse(res.text) as T
    } catch {
      throw new BiliApiError(-1, `响应解析失败：${res.text.slice(0, 120)}`)
    }
  } catch (err) {
    if (err instanceof BiliApiError) throw err
    if ((err as Error).name === 'AbortError') {
      throw new BiliApiError(-1, '请求超时，请检查网络连接')
    }
    throw new BiliApiError(-1, (err as Error).message || '未知网络错误')
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 请求返回原始二进制（如 protobuf 格式的弹幕分段）。
 * 与 requestText 的区别在于不做文本解码。
 */
export async function requestBinary(url: string, timeout = 15000): Promise<Uint8Array> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const cookie = await getCookieHeader()
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: '*/*',
      // 关键：禁用缓存。
      // 弹幕分段接口若命中缓存会返回 304 且 body 为空，
      // 表现为"某些视频弹幕只有第一段"。
      'Cache-Control': 'no-cache',
      Pragma: 'no-cache'
    }
    if (cookie) headers.Cookie = cookie

    const res = await fetch(url, {
      headers,
      signal: controller.signal,
      // Node 侧 fetch 默认可能走 HTTP 缓存，显式禁用
      cache: 'no-store'
    })
    if (!res.ok) throw new BiliApiError(res.status, `请求失败：HTTP ${res.status}`)
    const buf = await res.arrayBuffer()
    return new Uint8Array(buf)
  } catch (err) {
    if (err instanceof BiliApiError) throw err
    if ((err as Error).name === 'AbortError') throw new BiliApiError(-1, '请求超时')
    throw new BiliApiError(-1, (err as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 请求返回原始文本的接口（如弹幕 XML、字幕）。
 * 与 request 的区别在于不做 JSON 解析与 code 校验。
 */
export async function requestText(url: string, timeout = 15000): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const cookie = await getCookieHeader()
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: '*/*'
    }
    if (cookie) headers.Cookie = cookie

    const res = await fetch(url, { headers, signal: controller.signal })
    if (!res.ok) throw new BiliApiError(res.status, `请求失败：HTTP ${res.status}`)
    return await res.text()
  } catch (err) {
    if (err instanceof BiliApiError) throw err
    if ((err as Error).name === 'AbortError') throw new BiliApiError(-1, '请求超时')
    throw new BiliApiError(-1, (err as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 获取 WBI 的 mixinKey。优先读缓存，没有则请求 nav 接口。
 */
async function ensureMixinKey(): Promise<string> {
  if (hasMixinKey()) {
    const k = getCachedMixinKey()
    if (k) return k
  }
  const res = await rawRequest<{
    code: number
    data: { wbi_img?: { img_url: string; sub_url: string } }
  }>(`${API_HOST}/x/web-interface/nav`)
  if (res.code !== 0 && res.code !== -101) {
    throw new BiliApiError(res.code, '获取 WBI 密钥失败')
  }
  const wbi = res.data?.wbi_img
  if (!wbi) throw new BiliApiError(-1, '无法获取 WBI 密钥')
  updateMixinKey(wbi.img_url, wbi.sub_url)
  const key = getCachedMixinKey()
  if (!key) throw new BiliApiError(-1, 'WBI 密钥计算失败')
  return key
}

/**
 * 生成带 WBI 签名的查询串（供直播等非标准域名的接口复用）。
 *
 * 点播接口走 request() 时会自动签名，但直播用的是 api.live.bilibili.com
 * 这套独立域名，没法复用 request()，所以单独暴露一个签名函数。
 * 典型用法：弹幕服务器配置接口，不带签名会返回 -352 风控。
 */
export async function getWbiSigned(params: Record<string, string | number>): Promise<string> {
  const mixinKey = await ensureMixinKey()
  const signed = signParams(mixinKey, params)
  return Object.keys(signed)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(signed[k])}`)
    .join('&')
}

/**
 * 请求 B 站 API 并解包 data 字段。
 * 若接口返回需要 WBI 的错误码（-403 / -352），会自动刷新密钥重试一次。
 */
export async function request<T>(
  path: string,
  params: Record<string, string | number> = {},
  opts: RequestOptions = {}
): Promise<T> {
  const doRequest = async (useWbi: boolean): Promise<{ code: number; message: string; data: T }> => {
    let query = params
    if (useWbi) {
      const key = await ensureMixinKey()
      query = signParams(key, params) as Record<string, string>
    }
    const qs = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)])
    ).toString()
    const url = `${opts.host ?? API_HOST}${path}${qs ? `?${qs}` : ''}`
    return rawRequest<{ code: number; message: string; data: T }>(url, opts)
  }

  let res = await doRequest(Boolean(opts.wbi))

  // 密钥过期或风控挑战（-403/-352）时，清缓存重试一次
  if (opts.wbi && (res.code === -403 || res.code === -352)) {
    // 必须用 clearMixinKey()：updateMixinKey('', '') 会用空串算出
    // 'undefinedundefined...' 这样的假密钥并缓存下来，
    // 之后所有 WBI 请求都会带着错误签名，被风控连续拒绝（-412）。
    clearMixinKey()
    res = await doRequest(true)
  }

  if (res.code !== 0) {
    // -101 表示未登录，单独提示
    const msg =
      res.code === -101
        ? '未登录或登录已失效'
        : res.code === -412
          ? '请求被风控拦截，请稍后重试'
          : res.message || `接口错误 ${res.code}`
    throw new BiliApiError(res.code, msg)
  }
  return res.data
}

/** 请求 passport 域下的接口（登录相关） */
export async function passportRequest<T>(
  path: string,
  params: Record<string, string | number> = {},
  opts: RequestOptions = {}
): Promise<{ code: number; message: string; data: T }> {
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)])
  ).toString()
  const url = `${PASSPORT_HOST}${path}${qs ? `?${qs}` : ''}`
  return rawRequest<{ code: number; message: string; data: T }>(url, {
    ...opts,
    headers: { Referer: 'https://www.bilibili.com/', ...opts.headers }
  })
}

/** passport 域 POST 请求（短信登录等，需捕获 Set-Cookie） */
export async function passportRequestPost<T>(
  path: string,
  body: Record<string, string | number>,
  opts: RequestOptions = {}
): Promise<{ code: number; message: string; data: T; setCookies: string[] }> {
  const url = `${PASSPORT_HOST}${path}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeout ?? 15000)
  try {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...opts.headers
    }
    const cookie = await getCookieHeader()
    if (cookie) headers.Cookie = cookie

    const bodyStr = new URLSearchParams(
      Object.entries(body).map(([k, v]) => [k, String(v)])
    ).toString()

    const res = await fetch(url, { method: 'POST', headers, body: bodyStr, signal: controller.signal })
    const text = await res.text()
    let json: { code: number; message: string; data: T }
    try {
      json = JSON.parse(text)
    } catch {
      throw new BiliApiError(-1, `响应解析失败：${text.slice(0, 120)}`)
    }

    const h = res.headers as Headers & { getSetCookie?: () => string[] }
    const setCookies: string[] = typeof h.getSetCookie === 'function' ? h.getSetCookie() : []
    if (setCookies.length === 0) {
      const single = res.headers.get('set-cookie')
      if (single) setCookies.push(single)
    }

    return { ...json, setCookies }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new BiliApiError(-1, '请求超时')
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** 判断是否为未登录错误 */
export function isAuthError(err: unknown): boolean {
  return err instanceof BiliApiError && err.code === -101
}

/**
 * 带 Set-Cookie 捕获的 passport 请求（专用于登录）。
 *
 * 为什么需要单独实现：
 *  B 站登录成功后，身份 Cookie（SESSDATA 等）由响应的 Set-Cookie 头下发。
 *  主进程使用 Node 的 fetch，它不会把 Set-Cookie 写入 Electron 的 Cookie 仓库，
 *  因此必须手动捕获并写回 session，行为才与浏览器一致。
 *
 *  另外 SESSDATA 本身包含 URL 编码字符（如 `%2C`），若改用跳转 URL 里的
 *  query 参数并用 URLSearchParams 解析，会被二次解码导致 Cookie 失效，
 *  这也是"登录成功但重启后掉线"的常见根因。
 */
export async function passportRequestCapture<T>(
  path: string,
  params: Record<string, string | number> = {}
): Promise<{ code: number; message: string; data: T; setCookies: string[] }> {
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)])
  ).toString()
  const url = `${PASSPORT_HOST}${path}${qs ? `?${qs}` : ''}`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const headers: Record<string, string> = {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      Accept: 'application/json, text/plain, */*'
    }
    const cookie = await getCookieHeader()
    if (cookie) headers.Cookie = cookie

    const res = await fetch(url, { headers, signal: controller.signal })
    const text = await res.text()

    let json: { code: number; message: string; data: T }
    try {
      json = JSON.parse(text)
    } catch {
      json = { code: -1, message: `响应解析失败：${text.slice(0, 120)}`, data: null as unknown as T }
    }

    // Node 18+ 支持 getSetCookie()，可正确取到多条 Set-Cookie
    const h = res.headers as Headers & { getSetCookie?: () => string[] }
    const setCookies: string[] = typeof h.getSetCookie === 'function' ? h.getSetCookie() : []
    if (setCookies.length === 0) {
      const single = res.headers.get('set-cookie')
      if (single) setCookies.push(single)
    }

    return { ...json, setCookies }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new BiliApiError(-1, '请求超时')
    throw new BiliApiError(-1, (err as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把 Set-Cookie 头逐条写入 Electron 的 Cookie 仓库。
 * 只负责解析 name=value 与过期属性，domain 统一归到 .bilibili.com。
 */
export async function applySetCookies(setCookieHeaders: string[]): Promise<void> {
  for (const raw of setCookieHeaders) {
    if (!raw) continue
    const [pair, ...attrs] = raw.split(';')
    const eq = pair.indexOf('=')
    if (eq === -1) continue
    const name = pair.slice(0, eq).trim()
    // 注意：不 decode，Cookie 值应当原样保存
    const value = pair.slice(eq + 1).trim()
    if (!name) continue

    let expirationDate: number | undefined
    for (const attr of attrs) {
      const [kRaw, vRaw] = attr.split('=')
      const k = (kRaw ?? '').trim().toLowerCase()
      const v = (vRaw ?? '').trim()
      if (k === 'expires' && v) {
        const t = Date.parse(v)
        if (!Number.isNaN(t)) expirationDate = Math.floor(t / 1000)
      } else if (k === 'max-age' && v) {
        const n = Number(v)
        if (Number.isFinite(n)) expirationDate = Math.floor(Date.now() / 1000) + n
      }
    }

    const store = getCookieStore()
    await store.set({
      name,
      value,
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      httpOnly: false,
      ...(expirationDate ? { expirationDate } : {})
    })
  }
}

/** 把 Cookie 仓库刷到磁盘，避免快速退出导致登录态丢失 */
export async function flushCookies(): Promise<void> {
  await getCookieStore().flush().catch(() => {})
}
