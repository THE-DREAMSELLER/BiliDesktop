/**
 * B 站直播相关接口。
 *
 * 与点播不同，直播用的是一套独立域名（api.live.bilibili.com）：
 *  - 房间列表 / 房间详情 / 播放地址走普通 Cookie 鉴权
 *  - 弹幕服务器配置（getDanmuInfo）需要 WBI 签名，否则返回 -352 风控
 *
 * 播放流优先取 HLS（m3u8），因为 Electron 里 hls.js 兼容性最好；
 * 拿不到再退回 FLV，由页面层用原生 video 播放。
 */
import { getCookieHeader, getWbiSigned } from './http'
import { normalizeCover } from './content'
import type { LiveRoom, LiveArea, LivePlayInfo, LiveDanmuConf } from '../../shared/types'

const LIVE_REFERER = 'https://live.bilibili.com/'
const LIVE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 直播域名的原始请求（不走点播的 request 封装，因为域名不同） */
async function liveFetch<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const cookie = await getCookieHeader()
  const res = await fetch(url, {
    headers: {
      'User-Agent': LIVE_UA,
      Referer: LIVE_REFERER,
      Origin: 'https://live.bilibili.com',
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers
    }
  })
  const json = (await res.json()) as { code: number; message?: string; data?: T }
  if (json.code !== 0) {
    throw new Error(json.message || `直播接口错误（code ${json.code}）`)
  }
  return json.data as T
}

/* ========================= 分区 ========================= */

interface RawLiveArea {
  id: number
  name: string
  pic?: string
  list?: { id: number; name: string; parent_id: number; pic?: string }[]
}

/**
 * 直播分区列表。
 * 返回一级分区（网游/手游/单机…）及其二级子分区。
 * 部分一级分区的子分区多达 200 个，前端按需折叠展示。
 */
export async function fetchLiveAreas(): Promise<LiveArea[]> {
  const data = await liveFetch<RawLiveArea[]>('https://api.live.bilibili.com/room/v1/Area/getList?show_pinyin=1')
  return (data ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    pic: a.pic ? normalizeCover(a.pic) : '',
    subs: (a.list ?? []).map((s) => ({ id: s.id, name: s.name, parentId: s.parent_id }))
  }))
}

/* ========================= 房间 ========================= */

interface RawRecommendRoom {
  roomid: number
  uid: number
  title: string
  uname: string
  face: string
  system_cover?: string
  cover?: string
  user_cover?: string
  keyframe?: string
  online: number
  areaName?: string
  area_v2_name?: string
  area?: number
  watched_show?: { text_small?: string }
  is_bn?: number
  is_tv?: number
}

function normalizeRoom(r: RawRecommendRoom): LiveRoom {
  return {
    roomId: r.roomid,
    uid: r.uid,
    title: r.title,
    uname: r.uname,
    face: r.face ? normalizeCover(r.face) : '',
    cover: normalizeCover(r.system_cover || r.user_cover || r.cover || r.keyframe || ''),
    online: r.online ?? 0,
    areaName: r.area_v2_name || r.areaName || '',
    areaId: r.area ?? 0,
    watched: r.watched_show?.text_small || ''
  }
}

/** 推荐直播间（首页/默认列表） */
export async function fetchLiveRecommend(params: {
  page?: number
  pageSize?: number
}): Promise<LiveRoom[]> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 30
  const data = await liveFetch<RawRecommendRoom[]>(
    `https://api.live.bilibili.com/room/v1/room/get_user_recommend?page=${page}&page_size=${pageSize}`
  )
  return (data ?? []).map(normalizeRoom)
}

/**
 * 按分区拉取直播间。
 *
 * 注意接口选择：`xlive/web-interface/v1/second/getList` 和
 * `xlive/web-interface/v1/second/getListByArea` 这两个新接口实测都返回
 * -352 风控（即便带 WBI 签名也不行）。旧接口 `room/v1/area/getRoomList`
 * 反而稳定可用，所以这里用旧的。
 *
 * 它直接返回数组（不是 {list:[]}），字段是 roomid/area_name 这套。
 */
export async function fetchLiveByArea(params: {
  parentAreaId?: number
  areaId?: number
  page?: number
  pageSize?: number
}): Promise<LiveRoom[]> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 30
  const qs = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    sort_type: 'online'
  })
  if (params.parentAreaId) qs.set('parent_area_id', String(params.parentAreaId))
  if (params.areaId) qs.set('area_id', String(params.areaId))

  const data = await liveFetch<RawRecommendRoom[] | { list?: RawRecommendRoom[] }>(
    `https://api.live.bilibili.com/room/v1/area/getRoomList?${qs.toString()}`
  )
  const list = Array.isArray(data) ? data : (data?.list ?? [])
  return list.map(normalizeRoom)
}

/** 房间详情（含开播状态、在线人数、分区、公告等） */
export async function fetchLiveRoomInfo(roomId: number): Promise<LiveRoom & {
  description: string
  liveStatus: number
  attention: number
  parentAreaName: string
  tags: string
  keyframe: string
}> {
  const data = await liveFetch<{
    room_id: number
    uid: number
    title: string
    description: string
    live_status: number
    online: number
    attention: number
    area_name: string
    parent_area_name: string
    tags: string
    keyframe: string
    user_cover: string
    short_id: number
  }>(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${roomId}`)

  return {
    roomId: data.room_id,
    uid: data.uid,
    title: data.title,
    uname: '',
    face: '',
    cover: normalizeCover(data.user_cover || data.keyframe || ''),
    online: data.online ?? 0,
    areaName: data.area_name ?? '',
    areaId: 0,
    watched: '',
    description: data.description ?? '',
    liveStatus: data.live_status ?? 0,
    attention: data.attention ?? 0,
    parentAreaName: data.parent_area_name ?? '',
    tags: data.tags ?? '',
    keyframe: normalizeCover(data.keyframe || '')
  }
}

/** 主播信息（房间详情接口不含昵称/头像，需另查） */
export async function fetchLiveAnchor(uid: number): Promise<{ name: string; face: string; sign: string }> {
  try {
    const data = await liveFetch<{ info?: { uname: string; face: string; sign: string } }>(
      `https://api.live.bilibili.com/live_user/v1/Master/info?uid=${uid}`
    )
    return {
      name: data.info?.uname ?? '',
      face: data.info?.face ? normalizeCover(data.info.face) : '',
      sign: data.info?.sign ?? ''
    }
  } catch {
    return { name: '', face: '', sign: '' }
  }
}

/* ========================= 播放地址 ========================= */

interface RawPlayInfo {
  room_id: number
  live_status: number
  playurl_info?: {
    playurl?: {
      g_qn_desc?: { qn: number; desc: string }[]
      stream?: {
        protocol_name: string
        format?: {
          format_name: string
          codec?: {
            codec_name: string
            current_qn: number
            accept_qn: number[]
            base_url: string
            url_info: { host: string; extra: string; stream_ttl: number }[]
          }[]
        }[]
      }[]
    }
  }
}

/**
 * 直播播放地址。
 *
 * 优先 HLS（m3u8）：hls.js 能自适应码率、断流重连。
 * 拿不到 HLS 时退回 FLV。
 *
 * 注意 url_info 里的 host 和 base_url 要拼起来才是完整地址，
 * 且必须带上 extra 查询串（内含鉴权参数），否则 403。
 *
 * @param qn 指定清晰度。不传或传 10000（原画）时按最高可用处理。
 *           指定了但该清晰度不存在时，自动退回最高可用清晰度 ——
 *           因为 B 站给每个房间返回的 accept_qn 集合不一样
 *           （有的房间没有原画，有的没有蓝光），硬要一个不存在的会拿不到流。
 */
export async function fetchLivePlayUrl(roomId: number, qn?: number): Promise<LivePlayInfo> {
  const qs = new URLSearchParams({
    room_id: String(roomId),
    protocol: '0,1', // 0=http_stream(flv) 1=http_hls(m3u8)
    format: '0,1,2',
    codec: '0,1',
    qn: String(qn && qn > 0 ? qn : 10000),
    platform: 'web',
    ptype: '8',
    dolby: '5',
    panorama: '1'
  })

  const data = await liveFetch<RawPlayInfo>(
    `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?${qs.toString()}`
  )

  if (data.live_status !== 1) {
    throw new Error('主播未开播')
  }

  const streams = data.playurl_info?.playurl?.stream ?? []
  const qnDesc = data.playurl_info?.playurl?.g_qn_desc ?? []

  /* 收集「这个房间真实可用的清晰度」。
   *
   * g_qn_desc 只是清晰度字典（平台支持哪些），不代表这个房间真的推了这些档。
   * 真正可用的是各 codec 的 accept_qn —— 那才是主播实际推流覆盖到的集合。
   * 画质切换菜单必须按 accept_qn 生成，否则会出现「菜单里有 4K，
   * 选了却播不出」的情况。 */
  const availableQn = new Set<number>()
  for (const s of streams) {
    for (const f of s.format ?? []) {
      for (const c of f.codec ?? []) {
        for (const q of c.accept_qn ?? []) availableQn.add(q)
        if (c.current_qn) availableQn.add(c.current_qn)
      }
    }
  }

  /** 从流里拼出可用地址。preferQn 命中就用它，否则取该 codec 的默认档 */
  const buildUrl = (
    stream: (typeof streams)[number],
    preferQn?: number
  ): { url: string; qn: number; codec: string } | null => {
    /* 先在整条流里找有没有精确匹配 preferQn 的 codec。
     * 找不到就退回第一个可用 codec（保证总能播出画面）。 */
    let fallback: { url: string; qn: number; codec: string } | null = null
    for (const fmt of stream.format ?? []) {
      for (const c of fmt.codec ?? []) {
        const info = c.url_info?.[0]
        if (!info) continue
        const candidate = {
          url: `${info.host}${c.base_url}${info.extra}`,
          qn: c.current_qn,
          codec: c.codec_name
        }
        if (!fallback) fallback = candidate
        if (preferQn && c.current_qn === preferQn) return candidate
      }
    }
    return fallback
  }

  const buildResult = (
    built: { url: string; qn: number; codec: string },
    type: 'hls' | 'flv'
  ): LivePlayInfo => ({
    url: built.url,
    type,
    quality: qnDesc.find((q) => q.qn === built.qn)?.desc ?? `qn${built.qn}`,
    /* 按清晰度从高到低排序，和播放器里的画质菜单一致。
     * 只保留 accept_qn 里真实存在的档位。 */
    qualityDesc: qnDesc
      .filter((q) => availableQn.has(q.qn))
      .map((q) => ({ qn: q.qn, desc: q.desc }))
      .sort((a, b) => b.qn - a.qn),
    codec: built.codec,
    liveStatus: data.live_status
  })

  // 先找 HLS
  const hlsStream = streams.find((s) => s.protocol_name === 'http_hls')
  if (hlsStream) {
    const built = buildUrl(hlsStream, qn)
    if (built) return buildResult(built, 'hls')
  }

  // 退回 FLV
  const flvStream = streams.find((s) => s.protocol_name === 'http_stream')
  if (flvStream) {
    const built = buildUrl(flvStream, qn)
    if (built) return buildResult(built, 'flv')
  }

  throw new Error('该直播间暂无可用直播流（可能已下播）')
}

/* ========================= 弹幕服务器配置 ========================= */

/**
 * 弹幕服务器配置。
 *
 * 必须走 WBI 签名 —— 直接请求会返回 -352 风控。
 * 返回 token 与可用节点列表，WebSocket 认证时要用 token。
 */
export async function fetchLiveDanmuConf(roomId: number): Promise<LiveDanmuConf> {
  const signed = await getWbiSigned({ id: roomId, type: 0 })
  const data = await liveFetch<{
    token: string
    host_list: { host: string; port: number; wss_port: number; ws_port: number }[]
  }>(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${signed}`)

  if (!data.token || !data.host_list?.length) {
    throw new Error('未获取到弹幕服务器信息')
  }

  return {
    token: data.token,
    hosts: data.host_list.map((h) => ({ host: h.host, wssPort: h.wss_port, wsPort: h.ws_port }))
  }
}
