/**
 * 用户与登录相关接口：用户信息、扫码登录、收藏夹、历史、稍后再看
 */
import { getCookieStore } from './cookie-store'
import {
  request,
  passportRequest,
  passportRequestPost,
  passportRequestCapture,
  applySetCookies,
  flushCookies,
  getLoginCookies,
  invalidateCookieCache,
  isLoggedIn
} from './http'
import { normalizeCover } from './content'
import { updateMixinKey } from './wbi'
import type { FavFolder, Paged, QrLoginState, UserInfo, VideoCard } from '../../shared/types'

/**
 * 获取当前登录用户信息。未登录时返回 null。
 */
export async function fetchUserInfo(): Promise<UserInfo | null> {
  if (!(await isLoggedIn())) return null

  try {
    const data = await request<{
      isLogin: boolean
      mid: number
      uname: string
      face: string
      sign: string
      level_info: { current_level: number }
      vipStatus?: number
      /** 粉丝数 */
      follower?: number
      /** 关注数 */
      following?: number
      wbi_img: { img_url: string; sub_url: string }
    }>('/x/web-interface/nav')

    // 顺便刷新 WBI 密钥缓存
    if (data.wbi_img) updateMixinKey(data.wbi_img.img_url, data.wbi_img.sub_url)

    if (!data.isLogin) return null

    // nav 不含关注/粉丝数，用关系统计接口补全（失败不影响登录态）
    let following = data.following ?? 0
    let follower = data.follower ?? 0
    if (!following || !follower) {
      try {
        const stat = await request<{ following?: number; follower?: number }>('/x/relation/stat', {
          vmid: data.mid
        })
        following = stat.following ?? following
        follower = stat.follower ?? follower
      } catch {
        /* 忽略 */
      }
    }

    return {
      mid: data.mid,
      uname: data.uname,
      face: normalizeCover(data.face),
      sign: data.sign ?? '',
      level: data.level_info?.current_level ?? 0,
      isLogin: true,
      vipStatus: data.vipStatus,
      following,
      follower
    }
  } catch {
    return null
  }
}

/**
 * 申请登录二维码
 */
export async function createQrCode(): Promise<QrLoginState> {
  // 先清除可能残留的扫码 cookie，避免状态串号
  await getCookieStore().remove('passport.bilibili.com', 'buvid3').catch(() => {})

  // 注意：二维码接口位于 passport.bilibili.com，api.bilibili.com 下该路径返回 404
  const res = await passportRequest<{ url: string; qrcode_key: string }>(
    '/x/passport-login/web/qrcode/generate'
  )

  if (res.code !== 0 || !res.data?.url) {
    throw new Error(res.message || '获取登录二维码失败')
  }
  return { url: res.data.url, qrcodeKey: res.data.qrcode_key, status: 'pending' }
}

/**
 * 轮询扫码状态。
 * 返回码：0 成功 / 86038 二维码失效 / 86090 已扫码未确认 / 86101 未扫码
 */
export async function pollQrCode(qrcodeKey: string): Promise<QrLoginState> {
  // 使用带 Set-Cookie 捕获的版本，登录成功时直接拿到身份 Cookie
  const res = await passportRequestCapture<{
    url: string
    refresh_token: string
    timestamp: number
    code: number
    message: string
  }>('/x/passport-login/web/qrcode/poll', { qrcode_key: qrcodeKey })

  const data = res.data ?? { code: res.code, url: '', message: res.message, refresh_token: '', timestamp: 0 }

  switch (data.code) {
    case 0: {
      // 优先使用响应头里的 Set-Cookie（与浏览器完全一致）
      await applySetCookies(res.setCookies)
      // 兜底：若没拿到 SESSDATA，再从跳转 URL 里按"不解码"的方式提取
      const cookies = await getLoginCookies()
      if (!cookies.SESSDATA && data.url) {
        await persistLoginCookies(data.url)
      }
      // 立刻刷盘，防止用户马上关应用导致登录态丢失
      await flushCookies()
      return { url: data.url, qrcodeKey, status: 'confirmed', message: '登录成功' }
    }
    case 86090:
      return { url: '', qrcodeKey, status: 'scanned', message: '已扫码，请在手机上确认' }
    case 86038:
      return { url: '', qrcodeKey, status: 'expired', message: '二维码已失效，请刷新' }
    default:
      return { url: '', qrcodeKey, status: 'pending', message: '等待扫码' }
  }
}

/**
 * 从登录成功的跳转 URL 中提取 Cookie 并写入 session（兜底方案）。
 *
 * 关键：不能使用 URLSearchParams 解析，因为它会把 `%2C` 之类解码，
 * 而 Cookie 值必须与 Set-Cookie 中的原始形态保持一致，否则校验失败。
 * 这里改为按 `&` / `=` 手工切分，保持原始字符串。
 */
async function persistLoginCookies(loginUrl: string): Promise<void> {
  const qIndex = loginUrl.indexOf('?')
  if (qIndex === -1) return
  const query = loginUrl.slice(qIndex + 1)

  const rawParams: Record<string, string> = {}
  for (const seg of query.split('&')) {
    const eq = seg.indexOf('=')
    if (eq === -1) continue
    rawParams[seg.slice(0, eq)] = seg.slice(eq + 1) // 不解码
  }

  const needed = ['DedeUserID', 'DedeUserID__ckMd5', 'SESSDATA', 'bili_jct']
  const expireAt = Math.floor(Date.now() / 1000) + 180 * 24 * 3600
  const store = getCookieStore()

  for (const name of needed) {
    const value = rawParams[name]
    if (!value) continue
    await store.set({
      name,
      value,
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      httpOnly: false,
      expirationDate: expireAt
    })
  }
}

/**
 * 手动写入 Cookie 字符串（支持从浏览器复制的一整串 Cookie）
 */
export async function setCookiesFromString(cookieStr: string): Promise<boolean> {
  const parts = cookieStr.split(';')
  const map: Record<string, string> = {}
  for (const p of parts) {
    const idx = p.indexOf('=')
    if (idx === -1) continue
    map[p.slice(0, idx).trim()] = p.slice(idx + 1).trim()
  }

  const needed = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']
  if (!map.SESSDATA) {
    throw new Error('Cookie 中缺少 SESSDATA 字段')
  }

  const expireAt = Math.floor(Date.now() / 1000) + 180 * 24 * 3600
  const store = getCookieStore()
  for (const name of needed) {
    if (!map[name]) continue
    await store.set({
      name,
      value: map[name],
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      httpOnly: false,
      expirationDate: expireAt
    })
  }
  // 立即落盘，保证重启后仍登录
  await flushCookies()
  // Cookie 变了，让请求层缓存失效
  invalidateCookieCache()
  return true
}

/** 退出登录：清除 B 站所有 Cookie */
export async function logout(): Promise<void> {
  const store = getCookieStore()
  await store.clear()
  // Cookie 变了，必须让请求层的缓存立即失效
  invalidateCookieCache()
  await flushCookies()
}

/**
 * 从收藏夹 attr 位掩码解析隐私状态。
 *
 * 实测（2026-12）：B 站 /x/v3/fav/folder/created/list-all 与 /folder/info
 * **都不返回 privacy 字段**，只返回 attr 整数位掩码。原先代码读 `privacy ?? 0`
 * 导致所有收藏夹永远显示「公开」，切私密也看不出效果。
 *
 * 实验验证：attr 的 **bit0** 就是隐私位
 *   attr & 1 === 1 → 私密
 *   attr & 1 === 0 → 公开
 * （用同一收藏夹交替设置 privacy=1/0，attr 在 23↔22 之间变化，XOR = 1）
 */
export function parseFavPrivacy(folder: { privacy?: number; attr?: number }): 0 | 1 {
  // 服务端若某天直接返回 privacy，优先用它
  if (folder.privacy != null) return folder.privacy === 1 ? 1 : 0
  if (folder.attr != null) return (folder.attr & 1) === 1 ? 1 : 0
  // 两者都没有时按公开处理（默认收藏夹通常是公开的）
  return 0
}

/**
 * 收藏夹列表
 */
export async function fetchFavFolders(mid: number): Promise<FavFolder[]> {
  const data = await request<{
    list?: {
      id: number
      fid: number
      mid: number
      title: string
      media_count: number
      privacy?: number
      attr?: number
    }[]
  }>('/x/v3/fav/folder/created/list-all', { up_mid: mid })

  const list = data.list ?? []
  return list.map((f) => ({
    id: f.id,
    fid: f.fid,
    mid: f.mid,
    title: f.title,
    media_count: f.media_count,
    privacy: parseFavPrivacy(f),
    attr: f.attr
  }))
}

/**
 * 读取单个收藏夹的完整信息（含权威 privacy 状态）。
 *
 * 设置隐私后用它回读校验：B 站 edit 接口可能返回 code:0 但实际未生效
 * （例如目标状态与当前状态相同，或服务端静默忽略），必须回读确认。
 */
export async function fetchFavFolderInfo(mediaId: number): Promise<{
  id: number
  title: string
  privacy: 0 | 1
  attr?: number
  media_count: number
}> {
  const info = await request<{
    id: number
    title: string
    privacy?: number
    attr?: number
    media_count: number
  }>('/x/v3/fav/folder/info', { media_id: mediaId })
  return {
    id: info.id,
    title: info.title,
    privacy: parseFavPrivacy(info),
    attr: info.attr,
    media_count: info.media_count
  }
}

/**
 * 收藏夹内容
 */
export async function fetchFavContent(params: {
  mediaId: number
  page?: number
  pageSize?: number
}): Promise<Paged<VideoCard>> {
  const data = await request<{
    info: { media_count: number }
    medias: {
      id: number
      bvid: string
      title: string
      cover: string
      duration: number
      pubtime: number
      upper: { mid: number; name: string; face: string }
      cnt_info: { play: number; danmaku: number }
      attr: number
    }[]
    has_more: boolean
  }>('/x/v3/fav/resource/list', {
    media_id: params.mediaId,
    pn: params.page ?? 1,
    ps: params.pageSize ?? 20,
    keyword: '',
    order: 'mtime',
    type: 0,
    tid: 0,
    platform: 'web'
  })

  const list: VideoCard[] = (data.medias ?? [])
    .filter((m) => m && m.bvid) // attr 失效条目会被过滤
    .map((m) => ({
      aid: m.id,
      bvid: m.bvid,
      cid: 0,
      title: m.title,
      cover: normalizeCover(m.cover),
      duration: m.duration,
      pubdate: m.pubtime,
      owner: m.upper ? { mid: m.upper.mid, name: m.upper.name, face: normalizeCover(m.upper.face) } : { mid: 0, name: '未知UP' },
      stat: { view: m.cnt_info?.play ?? 0, danmaku: m.cnt_info?.danmaku ?? 0 }
    }))

  return {
    list,
    page: { pageNum: params.page ?? 1, pageSize: params.pageSize ?? 20, total: data.info?.media_count ?? 0 },
    hasMore: Boolean(data.has_more)
  }
}

/**
 * 上报观看进度到 B 站（让历史记录与官方客户端同步）。
 *
 * B 站网页端播放器靠两个接口把进度写回服务端：
 *  1. /x/click-interface/web/heartbeat  —— 播放中周期性上报（网页端每 15s 一次）
 *  2. /x/click-interface/click/web/h5   —— 首次播放时登记一条历史
 * 只调 heartbeat 也能更新进度，但新视频不会出现在历史列表里，
 * 所以首次进入视频时先调 click 登记，之后靠 heartbeat 推进进度。
 *
 * 参数说明（与网页端一致）：
 *  - aid / cid：视频 id 与分 P id
 *  - played_time：当前播放到第几秒
 *  - realtime：本次实际播放时长（网页端用 played_time 近似）
 *  - start_ts：开始播放的时间戳（秒）
 *  - type=3 / sub_type=0 / dt=2 / play_type=0：网页端固定值
 */
export async function reportHistoryHeartbeat(params: {
  aid: number
  cid: number
  bvid?: string
  /** 当前播放进度（秒） */
  playedTime: number
  /** 开始播放的时间戳（秒），缺省用当前时间 */
  startTs?: number
}): Promise<void> {
  const csrf = await getCsrfToken()
  const played = Math.max(0, Math.floor(params.playedTime))
  await request(
    '/x/click-interface/web/heartbeat',
    {},
    {
      method: 'POST',
      body: {
        aid: params.aid,
        cid: params.cid,
        ...(params.bvid ? { bvid: params.bvid } : {}),
        played_time: played,
        realtime: played,
        start_ts: params.startTs ?? Math.floor(Date.now() / 1000),
        type: 3,
        sub_type: 0,
        dt: 2,
        play_type: 0,
        csrf
      } as Record<string, string | number>
    }
  )
}

/**
 * 首次播放登记（写入历史列表）。
 * 与 heartbeat 配合使用：click 建条目，heartbeat 更新进度。
 */
export async function reportHistoryClick(params: {
  aid: number
  cid: number
  bvid?: string
}): Promise<void> {
  const csrf = await getCsrfToken()
  const self = await fetchUserInfo().catch(() => null)
  await request(
    '/x/click-interface/click/web/h5',
    {},
    {
      method: 'POST',
      body: {
        aid: params.aid,
        cid: params.cid,
        ...(params.bvid ? { bvid: params.bvid } : {}),
        part: 1,
        ...(self?.mid ? { mid: self.mid } : {}),
        played_time: 0,
        realtime: 0,
        start_ts: Math.floor(Date.now() / 1000),
        type: 3,
        sub_type: 0,
        dt: 2,
        play_type: 0,
        csrf
      } as Record<string, string | number>
    }
  )
}

/**
 * 观看历史
 *
 * B 站有两个历史接口：
 *  1. /x/web-interface/history/cursor —— 游标分页，需要 WBI 签名。
 *     这个接口对第三方客户端限流极严，实测极易返回 -412「request was banned」，
 *     一旦触发会持续封禁数分钟以上，表现为历史页翻页彻底失效。
 *  2. /x/v2/history —— 传统页码分页，不需要 WBI，实测稳定可用，
 *     且自带 progress / duration / view_at / bvid / cid 全部需要的字段。
 *
 * 因此这里优先用 2（稳定），只有在它失败时才回退到 1。
 */
export async function fetchHistory(params: {
  page?: number
  pageSize?: number
  maxAid?: number
}): Promise<Paged<VideoCard> & { nextKey: { max: number; viewAt: number } | null }> {
  const pageNum = params.page ?? 1
  const pageSize = params.pageSize ?? 20

  /* ---------- 主路径：/x/v2/history（页码分页，稳定） ---------- */
  try {
    const data = await request<
      {
        aid: number
        bvid: string
        cid: number
        title: string
        pic: string
        duration: number
        pubdate: number
        view_at: number
        progress?: number
        owner?: { mid: number; name: string }
      }[]
    >('/x/v2/history', { pn: pageNum, ps: pageSize })

    const rows = Array.isArray(data) ? data : []
    const list: VideoCard[] = rows
      .filter((h) => h.bvid)
      .map((h) => ({
        aid: h.aid,
        bvid: h.bvid,
        cid: h.cid,
        title: h.title,
        cover: normalizeCover(h.pic),
        duration: h.duration,
        pubdate: h.view_at || h.pubdate,
        owner: { mid: h.owner?.mid ?? 0, name: h.owner?.name ?? '' },
        stat: { view: 0, danmaku: 0 },
        // 保留观看进度与观看时间，历史页据此显示「看到 xx:xx」并支持续播
        progress: h.progress ?? 0,
        viewAt: h.view_at ?? 0
      }))

    // 注意：不能用「不满一页」判断到底。
    // /x/v2/history 的第一页经常只返回 19 条（< ps=20），
    // 但后面还有大量历史记录。只有空页才说明真的到底了。
    const hasMore = rows.length > 0
    return {
      list,
      page: { pageNum, pageSize, total: 0 },
      hasMore,
      // 页码分页没有游标，用 pageNum 作为 nextKey.max 便于调用方统一处理
      nextKey: hasMore ? { max: pageNum + 1, viewAt: list[list.length - 1]?.viewAt ?? 0 } : null
    }
  } catch {
    /* 主路径失败，回退到游标接口 */
  }

  /* ---------- 回退路径：/x/web-interface/history/cursor ---------- */
  const data = await request<{
    list?: {
      title: string
      cover: string
      author_name: string
      author_mid: number
      duration: number
      pubdate: number
      view_at: number
      /** 观看进度（秒） */
      progress?: number
      history: { oid: number; bvid: string; cid: number; page?: number; epid?: number }
    }[]
    cursor: { is_end: boolean; ps: number; max: number; view_at: number }
  }>(
    '/x/web-interface/history/cursor',
    {
      ps: pageSize,
      type: 'archive',
      max: params.maxAid ?? 0
    },
    { wbi: true }
  )

  const list: VideoCard[] = (data.list ?? [])
    .filter((h) => h.history?.bvid)
    .map((h) => ({
      aid: h.history.oid,
      bvid: h.history.bvid,
      cid: h.history.cid,
      title: h.title,
      cover: normalizeCover(h.cover),
      duration: h.duration,
      pubdate: h.view_at || h.pubdate,
      owner: { mid: h.author_mid, name: h.author_name },
      stat: { view: 0, danmaku: 0 },
      // 保留观看进度与观看时间，历史页据此显示「看到 xx:xx」并支持续播
      progress: h.progress ?? 0,
      viewAt: h.view_at ?? 0
    }))

  const cursor = data.cursor
  return {
    list,
    page: { pageNum, pageSize, total: 0 },
    hasMore: Boolean(cursor && !cursor.is_end),
    nextKey: cursor ? { max: cursor.max, viewAt: cursor.view_at } : null
  }
}

/**
 * 稍后再看列表
 */
export async function fetchToView(): Promise<VideoCard[]> {
  const data = await request<{
    list?: {
      aid: number
      bvid: string
      cid: number
      title: string
      pic: string
      duration: number
      pubdate: number
      owner: { mid: number; name: string }
      stat: { view: number; danmaku: number }
    }[]
  }>('/x/v2/history/toview')

  return (data.list ?? []).map((v) => ({
    aid: v.aid,
    bvid: v.bvid,
    cid: v.cid,
    title: v.title,
    cover: normalizeCover(v.pic),
    duration: v.duration,
    pubdate: v.pubdate,
    owner: v.owner ?? { mid: 0, name: '未知UP' },
    stat: { view: v.stat?.view ?? 0, danmaku: v.stat?.danmaku ?? 0 }
  }))
}

/** 读取 bili_jct（CSRF token，写操作需要） */
export async function getCsrfToken(): Promise<string> {
  const cookies = await getLoginCookies()
  const token = cookies.bili_jct
  if (!token) throw new Error('未登录，无法执行此操作')
  return token
}

/**
 * 添加到稍后再看。
 *
 * 返回 true 表示「新加入」，false 表示「本来就在里面」。
 *
 * 为什么要先查一遍：B 站的 toview/add 接口是幂等的（重复添加不报错、
 * 也不产生重复条目），如果直接返回成功，UI 会一律提示「已添加」，
 * 用户重复点击时会误以为自己刚才没点成功。先查一次给出准确反馈。
 *
 * 查询失败时按「未知」处理，仍然执行添加（宁可多加也不要漏加）。
 */
export async function addToView(aid: number): Promise<boolean> {
  const csrf = await getCsrfToken()
  let alreadyIn = false
  try {
    const list = await fetchToView()
    alreadyIn = list.some((v) => v.aid === aid)
  } catch {
    /* 查询失败不影响添加 */
  }
  await request('/x/v2/history/toview/add', {}, {
    method: 'POST',
    body: { aid, csrf }
  })
  return !alreadyIn
}

/** 从稍后再看移除 */
export async function removeToView(aid: number): Promise<void> {
  const csrf = await getCsrfToken()
  await request('/x/v2/history/toview/del', {}, {
    method: 'POST',
    body: { aid, csrf }
  })
}

/* ========================= 短信验证码登录 ========================= */

/** 极验参数（人机验证初始化） */
export interface CaptchaParams {
  type: string
  token: string
  gt: string
  challenge: string
}

/** 获取极验人机验证参数 */
export async function fetchCaptcha(): Promise<CaptchaParams> {
  const res = await passportRequest<{
    type: string
    token: string
    geetest?: { challenge: string; gt: string }
    tencent?: { appid: string }
  }>('/x/passport-login/captcha', { source: 'main_web' })
  if (res.code !== 0) throw new Error(res.message || '获取验证码参数失败')
  const d = res.data
  if (d.type === 'geetest' && d.geetest) {
    return { type: 'geetest', token: d.token, gt: d.geetest.gt, challenge: d.geetest.challenge }
  }
  throw new Error('不支持的验证码类型')
}

/** 发送短信验证码（需要极验 validate/seccode） */
export async function sendSmsCode(params: {
  cid: string
  tel: string
  token: string
  challenge: string
  validate: string
  seccode: string
}): Promise<void> {
  const res = await passportRequestPost<{ captcha_key?: string }>(
    '/x/passport-login/web/sms/send',
    {
      cid: params.cid,
      tel: params.tel,
      source: 'main_web',
      token: params.token,
      challenge: params.challenge,
      validate: params.validate,
      seccode: params.seccode
    }
  )
  if (res.code !== 0) throw new Error(res.message || '发送验证码失败')
}

/** 短信验证码登录（成功后会设置 Cookie） */
export async function loginBySms(params: {
  cid: string
  tel: string
  code: string
  token: string
  challenge: string
  validate: string
  seccode: string
}): Promise<UserInfo> {
  const res = await passportRequestPost<{ url?: string }>(
    '/x/passport-login/web/login/sms',
    {
      cid: params.cid,
      tel: params.tel,
      code: params.code,
      source: 'main_web',
      token: params.token,
      challenge: params.challenge,
      validate: params.validate,
      seccode: params.seccode,
      keep: 1
    }
  )
  if (res.code !== 0) throw new Error(res.message || '登录失败')

  // 写入登录 Cookie
  await applySetCookies(res.setCookies)
  // 兜底：从跳转 URL 提取
  if (params.tel && res.data?.url) {
    await persistLoginCookies(res.data.url)
  }
  await flushCookies()

  const info = await fetchUserInfo()
  if (!info) throw new Error('登录态写入失败')
  return info
}
