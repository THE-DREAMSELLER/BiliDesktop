/**
 * 内容类接口：首页推荐、分区、搜索、视频详情、播放地址、弹幕
 */
import { request, requestText } from './http'
import { normalizeSeason } from './extras'
import { REGIONS, TOP_TIDS, TID_NAME, getTidName } from '../../shared/regions'
import type { VideoShot } from '../../shared/types'

export { REGIONS }
import type {
  Paged,
  PlayInfo,
  RecommendItem,
  SearchLive,
  SearchUser,
  SearchVideo,
  VideoCard,
  VideoDetail,
  VideoPage,
  DanmakuItem
} from '../../shared/types'

/** 分区定义（一级分区与典型二级分区） */

interface RawListResponse {
  list?: {
    aid: number
    bvid: string
    cid: number
    title: string
    pic?: string
    cover?: string
    duration?: number
    pubdate?: number
    owner?: { mid: number; name: string; face?: string }
    stat?: { view: number; danmaku: number; like?: number }
    desc?: string
    /** 分区 id / 名称（newlist 等接口会返回） */
    tid?: number
    tname?: string
    /** 搜索接口里的分区 id */
    typeid?: number
  }[]
  page?: { count?: number; num: number; size: number }
  no_more?: boolean
  /** newlist 接口的字段名 */
  archives?: {
    aid: number
    bvid: string
    cid: number
    title: string
    pic?: string
    duration?: number
    pubdate?: number
    owner?: { mid: number; name: string; face?: string }
    stat?: { view: number; danmaku: number; like?: number }
    desc?: string
    tid?: number
    tname?: string
  }[]
}

/** 统一补齐图片 URL 协议头（并升级到 https，避免 CSP 与混合内容问题） */
function normalizeCover(url?: string): string {
  if (!url) return ''
  let u = url.trim()
  if (u.startsWith('//')) u = `https:${u}`
  if (u.startsWith('http://')) u = `https://${u.slice(7)}`
  return u
}

function toCard(v: NonNullable<RawListResponse['list']>[number]): VideoCard {
  return {
    aid: v.aid,
    bvid: v.bvid,
    cid: v.cid ?? 0,
    title: v.title,
    cover: normalizeCover(v.pic ?? v.cover),
    duration: v.duration ?? 0,
    pubdate: v.pubdate ?? 0,
    owner: v.owner ?? { mid: 0, name: '未知UP' },
    stat: { view: v.stat?.view ?? 0, danmaku: v.stat?.danmaku ?? 0, like: v.stat?.like ?? 0 },
    desc: v.desc,
    tid: v.tid ?? v.typeid,
    tname: v.tname
  }
}

/**
 * 首页推荐（WBI 签名接口）。
 *
 * fresh_type 决定推荐策略（实测对照后选默认值）：
 *  - 1 / 2 / 3：更贴近账号画像（关注、历史、常看分区）
 *  - 4：全站探索模式，刻意推送陌生内容（旧版本用的值，个性化偏弱）
 *
 * fresh_idx 控制"刷到第几屏"，配合 y_num 可触发更多新内容。
 */
export async function fetchRecommend(params: {
  page?: number
  pageSize?: number
  freshIdx?: number
  /** 推荐策略，默认 3（贴近网页/客户端首页） */
  freshType?: number
}): Promise<RecommendItem[]> {
  const data = await request<{
    item?: {
      id: number
      bvid: string
      cid: number
      goto: string
      title: string
      pic: string
      duration: number
      pubdate: number
      owner: { mid: number; name: string; face: string }
      stat: { view: number; danmaku: number; like: number }
      rcmd_reason?: { content?: string; reason_type?: number }
      tid?: number
      tname?: string
    }[]
  }>(
    '/x/web-interface/wbi/index/top/feed/rcmd',
    {
      // 对齐网页端真实请求参数（feed_version=V8 是新版推荐流标识）
      y_num: 5,
      last_y_num: 5,
      fresh_type: params.freshType ?? 3,
      feed_version: 'V8',
      fresh_idx_1h: params.freshIdx ?? 1,
      fetch_row: 1,
      fresh_idx: params.freshIdx ?? 1,
      brush: params.page ?? 0,
      homepage_ver: 1,
      ps: params.pageSize ?? 24,
      screen: '1920-1080',
      seo_info: '',
      web_location: 333.818
    },
    { wbi: true }
  )

  return (data.item ?? []).map((it) => ({
    aid: it.id,
    bvid: it.bvid,
    cid: it.cid,
    title: it.title,
    cover: normalizeCover(it.pic),
    duration: it.duration,
    pubdate: it.pubdate,
    owner: it.owner ?? { mid: 0, name: '未知UP' },
    stat: { view: it.stat?.view ?? 0, danmaku: it.stat?.danmaku ?? 0, like: it.stat?.like ?? 0 },
    // reason_type: 1 = 已关注（这是个性化命中的直接证据）
    rcmdReason:
      it.rcmd_reason?.reason_type === 1
        ? '已关注'
        : (it.rcmd_reason?.content ?? undefined),
    tid: it.tid,
    tname: it.tname
  }))
}

/** 一级分区 tid（这些 tid 用 newlist 取最新视频，支持真实分页） */

/**
 * 分区视频列表。
 *
 * B 站分区接口现状（实测 2026-12）：
 *  - `/x/web-interface/ranking/v2?rid=<tid>` 只对**部分** tid 有效，二级分区多返回 -400；
 *  - `/x/web-interface/newlist?rid=<tid>` 对**一级分区**可用，且支持真实分页；
 *  - 二级分区没有稳定接口，改用 **搜索 + typeid 精确过滤**。
 *
 * 因此策略：
 *  1. 一级 tid → newlist；失败或无数据 → ranking/v2 兜底
 *  2. 二级 tid → search(keyword=分区名) 并按 typeid 过滤；不足则放宽
 *  3. 最后再尝试 ranking/v2
 */
export async function fetchRegion(params: {
  tid: number
  name?: string
  page?: number
  pageSize?: number
}): Promise<Paged<VideoCard>> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 20
  const tid = params.tid

  // ---------- 1. 一级分区：newlist ----------
  if (TOP_TIDS.has(tid)) {
    try {
      const data = await request<RawListResponse>('/x/web-interface/newlist', {
        rid: tid,
        type: 0,
        pn: page,
        ps: pageSize
      })
      const raw = data.archives ?? data.list ?? []
      if (raw.length > 0) {
        const slice = raw.slice(0, pageSize)
        return {
          list: slice.map(toCard),
          page: { pageNum: page, pageSize, total: 0 },
          hasMore: raw.length >= pageSize
        }
      }
    } catch {
      /* 落到 ranking */
    }
  }

  // ---------- 2. 二级分区：搜索 + typeid 过滤 ----------
  const name = params.name || TID_NAME.get(tid) || ''
  if (!TOP_TIDS.has(tid) && name) {
    try {
      const data = await request<{
        numPages: number
        result?: {
          aid: number
          bvid: string
          title: string
          pic: string
          duration: string
          pubdate: number
          author: string
          mid: number
          play: number
          video_review: number
          description: string
          typeid?: string | number
          typename?: string
        }[]
      }>(
        '/x/web-interface/wbi/search/type',
        {
          search_type: 'video',
          keyword: name,
          page,
          // 多取一些，抵消 typeid 精确过滤造成的损耗，保证每页数量稳定
          page_size: Math.min(50, pageSize * 2),
          order: 'totalrank',
          duration: 0,
          tids: 0
        },
        { wbi: true }
      )
      const all = data.result ?? []
      const matched = all.filter((v) => Number(v.typeid) === tid)

      // 若精确命中不足一页，继续翻页补足（最多补 2 次），
      // 否则每页条数会在 13/14/20 之间浮动
      let pool = matched.length >= 5 ? matched : all
      let extraPage = page
      let guard = 0
      while (pool.length < pageSize && guard < 2) {
        extraPage++
        guard++
        try {
          const more = await request<{
            result?: {
              aid: number
              bvid: string
              title: string
              pic: string
              duration: string
              pubdate: number
              author: string
              mid: number
              play: number
              video_review: number
              description: string
              typeid?: string | number
              typename?: string
            }[]
          }>(
            '/x/web-interface/wbi/search/type',
            {
              search_type: 'video',
              keyword: name,
              page: extraPage,
              page_size: Math.min(50, pageSize * 2),
              order: 'totalrank',
              duration: 0,
              tids: 0
            },
            { wbi: true }
          )
          const add = more.result ?? []
          if (add.length === 0) break
          const seen = new Set(pool.map((v) => v.bvid))
          pool = [
            ...pool,
            ...add.filter((v) => Number(v.typeid) === tid && !seen.has(v.bvid))
          ]
        } catch {
          break
        }
      }

      // 统一固定页大小：始终裁剪为 pageSize 条
      const use = pool.slice(0, pageSize)
      if (use.length > 0) {
        const list: VideoCard[] = use.map((v) => ({
          aid: v.aid,
          bvid: v.bvid,
          cid: 0,
          title: v.title.replace(/<[^>]+>/g, ''),
          cover: normalizeCover(v.pic),
          duration: parseDurationText(v.duration),
          pubdate: v.pubdate,
          owner: { mid: v.mid, name: v.author },
          stat: { view: v.play, danmaku: v.video_review },
          desc: v.description,
          tid: Number(v.typeid) || tid,
          tname: v.typename || name
        }))
        return {
          list,
          page: { pageNum: page, pageSize, total: 0 },
          hasMore: page < (data.numPages ?? 1)
        }
      }
    } catch {
      /* 落到 ranking */
    }
  }

  // ---------- 3. ranking/v2 兜底 ----------
  try {
    const data = await request<{
      list: {
        aid: number
        bvid: string
        cid: number
        title: string
        pic: string
        duration: number
        pubdate: number
        owner: { mid: number; name: string; face: string }
        stat: { view: number; danmaku: number; like: number }
        desc?: string
        tid?: number
        tname?: string
      }[]
    }>('/x/web-interface/ranking/v2', { rid: tid, type: 'all' })
    const all = (data.list ?? []).map(toCard)
    const start = (page - 1) * pageSize
    return {
      list: all.slice(start, start + pageSize),
      page: { pageNum: page, pageSize, total: all.length },
      hasMore: start + pageSize < all.length
    }
  } catch {
    return { list: [], page: { pageNum: page, pageSize, total: 0 }, hasMore: false }
  }
}

/**
 * 热门视频
 */
export async function fetchPopular(page = 1, pageSize = 24): Promise<Paged<VideoCard>> {
  const data = await request<{
    no_more: boolean
    list: {
      aid: number
      bvid: string
      cid: number
      title: string
      pic: string
      duration: number
      pubdate: number
      owner: { mid: number; name: string; face: string }
      stat: { view: number; danmaku: number; like: number }
    }[]
  }>('/x/web-interface/popular', { pn: page, ps: pageSize })

  return {
    list: (data.list ?? []).map(toCard),
    page: { pageNum: page, pageSize, total: 0 },
    hasMore: !data.no_more
  }
}

/** 搜索结果中的 HTML 高亮标签清理，保留纯文本 */
function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, '')
}

/**
 * 搜索视频（WBI 签名）
 */
export async function searchVideos(params: {
  keyword: string
  page?: number
  order?: string
}): Promise<Paged<SearchVideo>> {
  const data = await request<{
    numResults: number
    numPages: number
    result?: {
      aid: number
      bvid: string
      title: string
      pic: string
      duration: string
      pubdate: number
      author: string
      mid: number
      play: number
      video_review: number
      description: string
    }[]
  }>(
    '/x/web-interface/wbi/search/type',
    {
      search_type: 'video',
      keyword: params.keyword,
      page: params.page ?? 1,
      page_size: 30,
      order: params.order ?? '',
      duration: 0,
      tids: 0
    },
    { wbi: true }
  )

  const page = params.page ?? 1
  const list: SearchVideo[] = (data.result ?? []).map((r) => ({
    aid: r.aid,
    bvid: r.bvid,
    cid: 0,
    title: stripHtml(r.title),
    rawTitle: r.title,
    cover: normalizeCover(r.pic),
    duration: parseDurationText(r.duration),
    pubdate: r.pubdate,
    owner: { mid: r.mid, name: r.author },
    stat: { view: r.play, danmaku: r.video_review },
    play: r.play,
    desc: r.description
  }))

  return {
    list,
    page: { pageNum: page, pageSize: 30, total: data.numResults ?? 0 },
    hasMore: page < (data.numPages ?? 1)
  }
}

/**
 * 搜索直播间。
 *
 * 和视频/用户搜索走同一个端点，只是 `search_type=live_room`。
 * 实测返回 20 条/页，字段和直播推荐列表不同（用 roomid / uface /
 * user_cover），所以单独映射成 SearchLive。
 */
export async function searchLives(params: {
  keyword: string
  page?: number
}): Promise<Paged<SearchLive>> {
  const data = await request<{
    numResults: number
    numPages: number
    result?: {
      roomid: number
      short_id?: number
      uid: number
      uname: string
      uface: string
      title: string
      cover?: string
      user_cover?: string
      cate_name?: string
      online?: number
      attentions?: number
      live_status?: number
    }[]
  }>(
    '/x/web-interface/wbi/search/type',
    {
      search_type: 'live_room',
      keyword: params.keyword,
      page: params.page ?? 1,
      page_size: 20
    },
    { wbi: true }
  )

  const page = params.page ?? 1
  const list: SearchLive[] = (data.result ?? [])
    .filter((r) => r.roomid > 0)
    .map((r) => ({
      roomId: r.roomid,
      shortId: r.short_id ?? 0,
      uid: r.uid,
      uname: stripHtml(r.uname ?? ''),
      face: normalizeCover(r.uface ?? ''),
      title: stripHtml(r.title ?? ''),
      // cover 是直播关键帧，user_cover 是主播设置的自定义封面，
      // 优先用后者（更稳定，关键帧有时是黑屏）
      cover: normalizeCover(r.user_cover || r.cover || ''),
      cateName: stripHtml(r.cate_name ?? ''),
      online: r.online ?? 0,
      attentions: r.attentions ?? 0,
      liveStatus: r.live_status ?? 0
    }))

  return {
    list,
    page: { pageNum: page, pageSize: 20, total: data.numResults ?? 0 },
    hasMore: page < (data.numPages ?? 1)
  }
}

/** "12:34" / "1:02:03" 转秒数 */
function parseDurationText(text: string | number): number {
  if (typeof text === 'number') return text
  if (!text) return 0
  const parts = text.split(':').map(Number)
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return 0
}

/**
 * 搜索用户（WBI 签名）
 */
export async function searchUsers(params: { keyword: string; page?: number }): Promise<Paged<SearchUser>> {
  const data = await request<{
    numResults: number
    numPages: number
    result?: {
      mid: number
      uname: string
      usign: string
      upic: string
      level: number
      fans: number
      videos: number
      is_live: number
    }[]
  }>(
    '/x/web-interface/wbi/search/type',
    {
      search_type: 'bili_user',
      keyword: params.keyword,
      page: params.page ?? 1,
      page_size: 30
    },
    { wbi: true }
  )

  const page = params.page ?? 1
  const list: SearchUser[] = (data.result ?? []).map((u) => ({
    mid: u.mid,
    uname: u.uname,
    usign: u.usign,
    upic: normalizeCover(u.upic),
    level: u.level,
    fans: u.fans,
    videos: u.videos,
    isLive: u.is_live
  }))

  return {
    list,
    page: { pageNum: page, pageSize: 30, total: data.numResults ?? 0 },
    hasMore: page < (data.numPages ?? 1)
  }
}

/**
 * 反查分区名称：先查内置表，查不到就用接口里视频自带的 tname 学习一次并缓存。
 * B 站没有公开的"分区总表"接口，这是最可靠的方式。
 */
const learnedTidNames = new Map<number, string>()
export async function resolveTidName(tid: number): Promise<string> {
  const known = getTidName(tid) || learnedTidNames.get(tid)
  if (known) return known

  // 依次尝试：排行榜 → 最新列表，从返回视频的 tname 字段学习
  const tryLearn = (items: { tname?: string }[]): string | undefined =>
    items.find((v) => v.tname)?.tname

  try {
    const r = await request<{ list?: { tname?: string }[] }>('/x/web-interface/ranking/v2', {
      rid: tid,
      type: 'all'
    })
    const name = tryLearn(r.list ?? [])
    if (name) {
      learnedTidNames.set(tid, name)
      return name
    }
  } catch {
    /* 忽略 */
  }

  try {
    const r = await request<{ archives?: { tname?: string }[]; list?: { tname?: string }[] }>(
      '/x/web-interface/newlist',
      { rid: tid, type: 0, pn: 1, ps: 10 }
    )
    const name = tryLearn(r.archives ?? r.list ?? [])
    if (name) {
      learnedTidNames.set(tid, name)
      return name
    }
  } catch {
    /* 忽略 */
  }

  return `分区 ${tid}`
}

/**
 * 视频详情（含分P信息）
 */
export async function fetchVideoDetail(bvidOrAid: string): Promise<VideoDetail> {
  // 支持三种输入：BV 号、av 号（av123 / 123）
  // /x/web-interface/view 用 bvid 或 aid 二选一传参
  const raw = bvidOrAid.trim()
  const avMatch = /^(?:av)?(\d+)$/i.exec(raw)
  const query: Record<string, string | number> = avMatch
    ? { aid: Number(avMatch[1]) }
    : { bvid: raw }
  const data = await request<{
    aid: number
    bvid: string
    cid: number
    title: string
    pic: string
    desc: string
    duration: number
    pubdate: number
    tid?: number
    tname?: string
    owner: { mid: number; name: string; face: string }
    stat: { view: number; danmaku: number; like: number; coin: number; favorite: number; share: number; reply: number }
    pages: { cid: number; page: number; part: string; duration: number }[]
    ugc_season?: unknown
    /* ---- 充电/付费相关字段（B 站未在文档中公开，实测存在）---- */
    is_upower_exclusive?: boolean
    is_upower_play?: boolean
    is_upower_preview?: number
    rights?: { arc_pay?: number; pay?: number; ugc_pay?: number }
  }>('/x/web-interface/view', query)

  return {
    aid: data.aid,
    bvid: data.bvid,
    cid: data.cid,
    title: data.title,
    cover: normalizeCover(data.pic),
    desc: data.desc,
    duration: data.duration,
    pubdate: data.pubdate,
    tid: data.tid,
    tname: data.tname || (data.tid ? await resolveTidName(data.tid) : undefined),
    owner: data.owner,
    stat: data.stat,
    pages: (data.pages ?? []).map(
      (p): VideoPage => ({ cid: p.cid, page: p.page, part: p.part, duration: p.duration })
    ),
    season: normalizeSeason(data.ugc_season),
    /* 充电专属：三个来源取或，任一为真即视为需要充电才能看 */
    isUpowerExclusive: Boolean(data.is_upower_exclusive),
    isUpowerPlay: Boolean(data.is_upower_play),
    upowerPreview: data.is_upower_preview ?? 0,
    isPayVideo: data.rights?.arc_pay === 1 || data.rights?.pay === 1
  }
}

interface PlayUrlData {
  quality: number
  accept_quality: number[]
  support_formats: {
    quality: number
    new_description: string
    can_watch_qn_reason?: number
  }[]
  dash?: {
    duration: number
    video: {
      id: number
      baseUrl: string
      base_url: string
      backupUrl?: string[]
      backup_url?: string[]
      bandwidth: number
      codecs: string
      width: number
      height: number
      frameRate?: string
      frame_rate?: string
      mimeType?: string
      mime_type?: string
    }[]
    audio: {
      id: number
      baseUrl: string
      base_url: string
      backupUrl?: string[]
      backup_url?: string[]
      bandwidth: number
      codecs: string
      sampleRate?: string
      sample_rate?: string
      channelCount?: number
    }[]
  }
  durl?: { url: string; size: number; length: number }[]
}

/** 视频编码优先级：Chromium 只稳定支持 H.264，AV1 次之，HEVC 无法解码 */
function videoCodecPriority(codecs?: string): number {
  const s = (codecs ?? '').toLowerCase()
  if (s.startsWith('avc') || s.includes('avc1')) return 0 // H.264，最优
  if (s.startsWith('av01')) return 1 // AV1，可软解
  if (s.startsWith('hev') || s.startsWith('hvc')) return 99 // HEVC，Chromium 不支持
  return 5
}

/** 音频编码优先级：AAC(mp4a) 可解，Dolby(ec-3/ac-3) 不可解 */
function audioCodecPriority(codecs?: string): number {
  const s = (codecs ?? '').toLowerCase()
  if (s.startsWith('mp4a')) return 0
  if (s.startsWith('ec-3') || s.startsWith('ac-3')) return 99
  return 5
}

/**
 * 视频缩略图（进度条悬停预览用）
 *
 * 接口返回雪碧图分片 + 一个 index 数组。index[i] 是「第 i 个格子的时间点」。
 *
 * 注意 index 数组的坑（实测）：它可能比实际有画面的格子多，开头还可能有重复项。
 * 例如 105 秒的视频返回 22 项，但雪碧图只有前 20 格有画面。
 * 所以这里原样传 times，由前端按「格子序号 → 时间点」查表，不要自己算间隔。
 */
export async function fetchVideoShot(params: {
  bvid: string
  cid: number
}): Promise<VideoShot | null> {
  try {
    const data = await request<{
      image?: string[]
      index?: number[]
      img_x_len?: number
      img_y_len?: number
      img_x_size?: number
      img_y_size?: number
    }>('/x/player/videoshot', { bvid: params.bvid, cid: params.cid, index: 1 })

    const images = (data.image ?? []).map((u) => normalizeCover(u))
    if (images.length === 0) return null

    const xLen = data.img_x_len ?? 5
    const yLen = data.img_y_len ?? 5
    const perSheet = xLen * yLen

    /* index 是每个格子的时间点。只保留「有分片可查」的部分：
     * 第 i 格属于第 floor(i / perSheet) 张分片，分片不存在就丢弃。 */
    const rawTimes = data.index ?? []
    const maxTiles = images.length * perSheet
    const times = rawTimes.slice(0, maxTiles)
    if (times.length === 0) return null

    return {
      images,
      xLen,
      yLen,
      xSize: data.img_x_size ?? 160,
      ySize: data.img_y_size ?? 90,
      times
    }
  } catch {
    return null
  }
}

/**
 * 相关推荐视频（播放结束后「播放下一条」用）。
 *
 * 用 B 站网页版的 related 接口。这个接口返回的是「看了这个视频的人还在看」
 * 的推荐列表，顺序由 B 站自己排，第一条通常就是最相关的。
 *
 * 注意接口可能返回自己，调用方要过滤掉当前视频。
 */
export async function fetchRelatedVideos(bvid: string): Promise<VideoCard[]> {
  const data = await request<
    {
      aid: number
      bvid: string
      cid?: number
      pic: string
      title: string
      pubdate?: number
      duration?: number
      owner?: { mid?: number; name?: string; face?: string }
      stat?: { view?: number; danmaku?: number; like?: number }
      desc?: string
      tid?: number
      tname?: string
    }[]
  >('/x/web-interface/archive/related', { bvid })

  return (data ?? [])
    .filter((v) => v?.bvid && v.bvid !== bvid && v.title)
    .map((v) => ({
      aid: Number(v.aid ?? 0),
      bvid: v.bvid,
      cid: Number(v.cid ?? 0),
      title: v.title,
      cover: normalizeCover(v.pic),
      duration: Number(v.duration ?? 0),
      pubdate: Number(v.pubdate ?? 0),
      owner: {
        mid: Number(v.owner?.mid ?? 0),
        name: v.owner?.name ?? '',
        face: normalizeCover(v.owner?.face)
      },
      stat: {
        view: Number(v.stat?.view ?? 0),
        danmaku: Number(v.stat?.danmaku ?? 0),
        like: Number(v.stat?.like ?? 0)
      },
      desc: v.desc,
      tid: v.tid,
      tname: v.tname
    }))
}

/**
 * 视频标签列表（用于"屏蔽此标签"）
 */
export async function fetchVideoTags(bvid: string): Promise<{ id: number; name: string }[]> {
  const data = await request<{ tag_id: number; tag_name: string }[]>(
    '/x/tag/archive/tags',
    { bvid }
  )
  return (data ?? [])
    .filter((t) => t?.tag_name && t.tag_name !== '')
    .map((t) => ({ id: Number(t.tag_id), name: t.tag_name }))
}

/** 将 dash 字段规整为统一结构（B 站接口同时存在驼峰与下划线两种命名） */
function normalizePlayInfo(data: PlayUrlData): PlayInfo {
  const dash = data.dash

  let videos = (dash?.video ?? []).map((v) => ({
    id: v.id,
    baseUrl: v.baseUrl ?? v.base_url,
    backupUrl: v.backupUrl ?? v.backup_url ?? [],
    bandwidth: v.bandwidth,
    codecs: v.codecs,
    width: v.width,
    height: v.height,
    frameRate: v.frameRate ?? v.frame_rate,
    mimeType: v.mimeType ?? v.mime_type
  }))

  // 先剔除 Chromium 无法解码的 HEVC 流，避免选到后黑屏 / 0:00
  const decodable = videos.filter((v) => videoCodecPriority(v.codecs) < 99)
  if (decodable.length > 0) videos = decodable

  // 按"清晰度(id) 降序 + 编码优先级 + 码率"排序：
  // 让 videos[0] 始终是"最高可用清晰度的 H.264 流"
  videos.sort(
    (a, b) =>
      b.id - a.id ||
      videoCodecPriority(a.codecs) - videoCodecPriority(b.codecs) ||
      b.bandwidth - a.bandwidth
  )

  let audios = (dash?.audio ?? []).map((a) => ({
    id: a.id,
    baseUrl: a.baseUrl ?? a.base_url,
    backupUrl: a.backupUrl ?? a.backup_url ?? [],
    bandwidth: a.bandwidth,
    codecs: a.codecs,
    sampleRate: a.sampleRate ?? a.sample_rate,
    channelCount: a.channelCount
  }))

  const decodableAudio = audios.filter((a) => audioCodecPriority(a.codecs) < 99)
  if (decodableAudio.length > 0) audios = decodableAudio
  audios.sort(
    (a, b) => audioCodecPriority(a.codecs) - audioCodecPriority(b.codecs) || b.bandwidth - a.bandwidth
  )

  // Hi-Res 无损音频（FLAC）单独存在于 dash.flac.audio
  const flacAudio = (dash as { flac?: { audio?: unknown } } | undefined)?.flac?.audio
  let hiRes: PlayInfo['hiRes']
  if (flacAudio) {
    const f = flacAudio as {
      id?: number
      baseUrl?: string
      base_url?: string
      backupUrl?: string[]
      backup_url?: string[]
      bandwidth?: number
      codecs?: string
      sampleRate?: number
      sample_rate?: number
      channelCount?: number
    }
    const url = f.baseUrl ?? f.base_url
    if (url) {
      hiRes = {
        baseUrl: url,
        backupUrl: f.backupUrl ?? f.backup_url ?? [],
        bandwidth: f.bandwidth ?? 0,
        codecs: f.codecs ?? 'fLaC',
        sampleRate: f.sampleRate ?? f.sample_rate,
        channelCount: f.channelCount
      }
    }
  }

  return {
    videos,
    audios,
    hiRes,
    durl: data.durl,
    acceptQuality: data.accept_quality ?? [],
    /* 画质权限：把 can_watch_qn_reason 透传给前端。
     *
     * 实测该字段：0 = 可看，3 = 需要大会员。
     * 未登录时请求 4K 会直接静默降级（can_watch_qn_reason 甚至为 0），
     * 登录的非大会员用户才会拿到 3，所以前端提示需要结合
     * 「请求画质 vs 实际画质」一起判断。 */
    supportFormats: (data.support_formats ?? []).map((f) => ({
      quality: f.quality,
      new_description: f.new_description,
      canWatchReason: f.can_watch_qn_reason ?? 0,
      needVip: (f.can_watch_qn_reason ?? 0) !== 0
    })),
    actualQuality: data.quality
  }
}

/**
 * 播放地址缓存：B 站 playurl 接口有频率风控，快速切换视频时容易触发。
 * 缓存 10 分钟可显著减少请求并加快切换。
 */
const playUrlCache = new Map<string, { at: number; data: PlayInfo }>()
const PLAY_URL_TTL = 10 * 60 * 1000

/**
 * 获取播放地址。
 * 高清（720P 及以上）与大会员清晰度需要登录 Cookie，否则只能拿到 360P。
 */
export async function fetchPlayUrl(params: {
  bvid: string
  cid: number
  /** 期望清晰度，默认 80（1080P） */
  quality?: number
}): Promise<PlayInfo> {
  const key = `${params.bvid}:${params.cid}:${params.quality ?? 80}`
  const hit = playUrlCache.get(key)
  if (hit && Date.now() - hit.at < PLAY_URL_TTL) return hit.data

  const data = await request<PlayUrlData>('/x/player/wbi/playurl', {
    bvid: params.bvid,
    cid: params.cid,
    qn: params.quality ?? 80,
    fnval: 4048, // DASH + 4K + HDR + 杜比 + 8K
    fnver: 0,
    fourk: 1,
    platform: 'pc'
  })
  const info = normalizePlayInfo(data)
  /* 记录请求画质，供前端判断「是否发生了降级」。
   * 注意缓存的是带 requestedQuality 的副本，不同 qn 走不同缓存 key，
   * 所以不会互相污染。 */
  info.requestedQuality = params.quality ?? 80
  playUrlCache.set(key, { at: Date.now(), data: info })
  // 简单容量控制
  if (playUrlCache.size > 200) {
    const first = playUrlCache.keys().next().value
    if (first) playUrlCache.delete(first)
  }
  return info
}

/**
 * 拉取弹幕。
 * 弹幕接口返回 XML（<d p="时间,模式,字号,颜色,时间戳,池,用户,行ID">文本</d>），需手工解析。
 * 若 XML 接口被限流，退回到 protobuf 接口不可用的情况，返回空列表。
 */
/**
 * 弹幕获取。
 *
 * 实现已迁移到 danmaku.ts（新分段接口 + protobuf 解析）。
 * 这里保留导出以兼容既有调用方；aid 用于新接口的 pid 参数，
 * 不传时仍能工作（新接口允许只带 oid）。
 */
export { fetchDanmaku } from './danmaku'

export { normalizeCover }

/* ==================== 搜索联想 / 热词 ==================== */

/**
 * 搜索联想词。
 *
 * 接口：https://s.search.bilibili.com/main/suggest?term=xxx&main_ver=v1
 * 注意这个域名和 api.bilibili.com 不同，所以不能用 request()，
 * 要用 requestText() 传完整 URL。
 *
 * 返回的 name 字段带 <em class="suggest_high_light"> 高亮标签，
 * 这里剥掉标签只保留纯文本（前端自己按关键词做高亮，更可控）。
 *
 * 该接口对未登录用户也开放，失败时返回空数组而不是抛错 ——
 * 联想词是输入辅助，不能因为它失败影响搜索本身。
 */
export async function fetchSearchSuggest(term: string): Promise<string[]> {
  const keyword = term.trim()
  if (!keyword) return []
  try {
    const url =
      'https://s.search.bilibili.com/main/suggest?main_ver=v1&term=' +
      encodeURIComponent(keyword)
    const text = await requestText(url, 5000)
    const json = JSON.parse(text) as {
      code?: number
      result?: { tag?: { value?: string; name?: string }[] }
    }
    if (json.code !== 0 && json.code != null) return []
    const tags = json.result?.tag ?? []
    const out: string[] = []
    const seen = new Set<string>()
    for (const t of tags) {
      // value 是纯文本，name 带 <em> 高亮；优先 value
      const raw = t.value ?? t.name ?? ''
      const clean = raw.replace(/<[^>]+>/g, '').trim()
      if (!clean || seen.has(clean)) continue
      seen.add(clean)
      out.push(clean)
      if (out.length >= 10) break
    }
    return out
  } catch {
    return []
  }
}

/**
 * 搜索热词（未输入内容时展示）。
 *
 * 接口：https://s.search.bilibili.com/main/hotword
 *
 * 注意字段名是 **list** 而不是 result（实测响应：
 *   { "code":0, "exp_str":"_", "list":[{ "keyword":"…", "show_name":"…" }] }）
 * 最初按 result 解析，导致永远返回空数组 —— 已修正。
 * 另一个备选接口 /x/web-interface/search/square 的字段是
 * data.trending.list，这里不混用，保持单一来源便于排查。
 */
export async function fetchSearchHotwords(): Promise<string[]> {
  try {
    const text = await requestText('https://s.search.bilibili.com/main/hotword?limit=20', 5000)
    const json = JSON.parse(text) as {
      code?: number
      list?: { keyword?: string; show_name?: string }[]
    }
    if (json.code !== 0 && json.code != null) return []
    const list = json.list ?? []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of list) {
      const k = (item.show_name ?? item.keyword ?? '').trim()
      if (!k || seen.has(k)) continue
      seen.add(k)
      out.push(k)
      if (out.length >= 12) break
    }
    return out
  } catch {
    return []
  }
}