/**
 * 扩展接口：评论区、三连（点赞/投币/收藏）、字幕、UP 主空间、合集。
 *
 * 说明：B 站非公开 Web 接口随时可能变更，这里把路径与参数集中在此文件，
 * 便于后续单独调整；所有写操作（点赞/投币/收藏）不自动重试。
 */
import { request, requestText, getWriteExtras, getLoginCookies, BiliApiError } from './http'
import { getCsrfToken, fetchFavFolderInfo } from './user'
import { normalizeCover } from './content'
import type {
  CommentItem,
  CommentPage,
  Paged,
  SubtitleTrack,
  UpSpace,
  VideoCard,
  VideoRelation,
  SeasonInfo,
  SeasonEpisode,
  DynamicItem,
  FollowState,
  FollowUser
} from '../../shared/types'

/* ========================= 评论区 ========================= */

interface RawReply {
  rpid: number
  oid: number
  mid: number
  root: number
  parent: number
  count: number
  like: number
  action: number
  ctime: number
  state?: number
  member: {
    mid: string
    uname: string
    avatar: string
    level_info?: { current_level: number }
  }
  content: {
    message: string
    /** 评论附带的图片（B 站用 emote/pictures 承载） */
    pictures?: { img_src: string }[]
  }
  replies?: RawReply[]
}

function toComment(r: RawReply, upperMid: number): CommentItem {
  return {
    rpid: r.rpid,
    oid: r.oid,
    mid: Number(r.member?.mid ?? r.mid),
    root: r.root,
    parent: r.parent,
    count: r.count ?? 0,
    like: r.like ?? 0,
    action: r.action ?? 0,
    ctime: r.ctime,
    content: r.content?.message ?? '',
    pictures: (r.content?.pictures ?? []).map((p) => normalizeCover(p.img_src)),
    member: {
      mid: Number(r.member?.mid ?? r.mid),
      name: r.member?.uname ?? '',
      face: normalizeCover(r.member?.avatar),
      level: r.member?.level_info?.current_level ?? 0,
      isUp: Number(r.member?.mid ?? r.mid) === upperMid
    },
    replies: (r.replies ?? []).slice(0, 3).map((x) => toComment(x, upperMid))
  }
}

/**
 * 视频评论列表（翻页式）。
 * @param aid 视频 avid（不是 bvid）
 * @param sort 0=时间 1=点赞 2=回复数
 */
export async function fetchComments(params: {
  aid: number
  /** 动态 id 等超长 oid，优先于 aid */
  oidStr?: string
  page?: number
  pageSize?: number
  sort?: number
  upperMid?: number
  /** 评论区类型：1 视频 / 17 动态（默认 1） */
  type?: number
}): Promise<CommentPage> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 20
  const oid = params.oidStr ?? String(params.aid)
  const data = await request<{
    page: { count: number; acount: number; num: number; size: number }
    replies: RawReply[] | null
    upper?: { mid: number }
  }>('/x/v2/reply', {
    type: params.type ?? 1,
    oid,
    sort: params.sort ?? 1,
    pn: page,
    ps: pageSize
  })

  const upperMid = params.upperMid ?? data.upper?.mid ?? 0
  const list = (data.replies ?? []).map((r) => toComment(r, upperMid))
  const total = data.page?.acount ?? data.page?.count ?? 0
  return {
    list,
    total,
    page,
    hasMore: page * pageSize < (data.page?.count ?? 0)
  }
}

/** 楼中楼（二级评论） */
export async function fetchCommentReplies(params: {
  aid: number
  root: number
  page?: number
  pageSize?: number
  upperMid?: number
  type?: number
}): Promise<CommentPage> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 20
  const data = await request<{
    page: { count: number }
    replies: RawReply[] | null
    upper?: { mid: number }
  }>('/x/v2/reply/reply', {
    type: params.type ?? 1,
    oid: params.aid,
    root: params.root,
    pn: page,
    ps: pageSize
  })

  const upperMid = params.upperMid ?? data.upper?.mid ?? 0
  const list = (data.replies ?? []).map((r) => toComment(r, upperMid))
  return {
    list,
    total: data.page?.count ?? 0,
    page,
    hasMore: page * pageSize < (data.page?.count ?? 0)
  }
}

/** 发表评论 */
export async function postComment(params: {
  aid: number
  oidStr?: string
  message: string
  root?: number
  parent?: number
  /** 评论区类型：1 视频 / 17 动态 */
  type?: number
}): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/x/v2/reply/add',
    {},
    {
      method: 'POST',
      body: {
        type: params.type ?? 1,
        oid: params.oidStr ?? String(params.aid),
        message: params.message,
        plat: 1,
        csrf,
        ...(params.root ? { root: params.root } : {}),
        ...(params.parent ? { parent: params.parent } : {})
      }
    }
  )
}

/** 给评论点赞 / 取消点赞 */
export async function likeComment(params: {
  aid: number
  rpid: number
  like: boolean
  type?: number
}): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/x/v2/reply/action',
    {},
    {
      method: 'POST',
      body: {
        type: params.type ?? 1,
        oid: params.aid,
        rpid: params.rpid,
        action: params.like ? 1 : 0,
        csrf
      }
    }
  )
}

/** 发送弹幕（需要登录；失败会抛错） */
export async function sendDanmaku(params: {
  cid: number
  bvid: string
  text: string
  /** 出现时间（秒） */
  time: number
  color?: number
  /** 字号：18 小 / 25 中 / 36 大 */
  fontSize?: 18 | 25 | 36
  /** 1 滚动 / 4 底部 / 5 顶部 */
  mode?: 1 | 4 | 5
}): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/x/v2/dm/post',
    {},
    {
      method: 'POST',
      body: {
        type: 1,
        oid: params.cid,
        bvid: params.bvid,
        msg: params.text,
        // 进度单位是毫秒
        progress: Math.floor(params.time * 1000),
        color: params.color ?? 16777215,
        fontsize: params.fontSize ?? 25,
        pool: 0,
        mode: params.mode ?? 1,
        plat: 1,
        csrf
      } as Record<string, string | number>
    }
  )
}

/* ========================= 三连 ========================= */

/** 查询当前用户对视频的点赞/投币/收藏状态与已投币数 */
export async function fetchVideoRelation(aid: number): Promise<VideoRelation> {
  const data = await request<{
    like: boolean
    coin: number
    favorite: boolean
    multiply?: number
  }>('/x/web-interface/archive/relation', { aid })
  return {
    like: Boolean(data.like),
    coin: (data.coin ?? 0) > 0,
    coinCount: data.coin ?? 0,
    favorite: Boolean(data.favorite)
  }
}

/** 点赞 / 取消点赞 */
export async function likeVideo(aid: number, like: boolean): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/x/web-interface/archive/like',
    {},
    { method: 'POST', body: { aid, like: like ? 1 : 2, csrf } }
  )
}

/** 投币 */
export async function coinVideo(aid: number, multiply: 1 | 2, alsoLike = true): Promise<void> {
  const csrf = await getCsrfToken()
  const extras = await getWriteExtras()
  await request(
    '/x/web-interface/coin/add',
    {},
    {
      method: 'POST',
      body: {
        aid,
        multiply,
        select_like: alsoLike ? 1 : 0,
        cross_domain: 'true',
        csrf,
        ...extras
      }
    }
  )
}

/** 收藏 / 取消收藏（默认收藏夹） */
export async function favVideo(aid: number, add: boolean, mediaId: number): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/medialist/gateway/coll/resource/deal',
    {},
    {
      method: 'POST',
      body: add
        ? { rid: aid, type: 2, add_media_ids: mediaId, csrf }
        : { rid: aid, type: 2, del_media_ids: mediaId, csrf }
    }
  )
}

/** 一键三连（点赞 + 投 2 币 + 收藏到默认夹） */
export async function tripleVideo(aid: number): Promise<{ like: boolean; coin: boolean; fav: boolean }> {
  const csrf = await getCsrfToken()
  const data = await request<{ like: boolean; coin: boolean; fav: boolean }>(
    '/x/web-interface/archive/like/triple',
    {},
    { method: 'POST', body: { aid, csrf } }
  )
  return {
    like: Boolean(data?.like),
    coin: Boolean(data?.coin),
    fav: Boolean(data?.fav)
  }
}

/* ========================= 字幕 ========================= */

interface RawSubtitle {
  id: number
  lan: string
  lan_doc: string
  is_lock: boolean
  subtitle_url: string
  type?: number
  ai_type?: number
  ai_status?: number
}

/**
 * 获取字幕列表。
 * 需要登录才能拿到（尤其中文/中文AI字幕）；未登录返回空数组。
 */
export async function fetchSubtitles(params: {
  bvid: string
  cid: number
  aid: number
}): Promise<{ list: SubtitleTrack[]; needLogin: boolean }> {
  try {
    const data = await request<{
      subtitle?: { subtitles?: RawSubtitle[] }
      need_login_subtitle?: boolean
    }>(
      '/x/player/wbi/v2',
      { bvid: params.bvid, cid: params.cid, aid: params.aid },
      { wbi: true }
    )
    const subs = data.subtitle?.subtitles ?? []
    return {
      list: subs.map((s) => ({
        id: String(s.id),
        lan: s.lan,
        lanDoc: s.lan_doc,
        // 协议相对地址补 https:
        url: s.subtitle_url?.startsWith('//') ? `https:${s.subtitle_url}` : s.subtitle_url,
        isAI: s.lan?.startsWith('ai-') || s.type === 1
      })),
      needLogin: Boolean(data.need_login_subtitle)
    }
  } catch {
    // 未登录或接口失败都按"无字幕"处理，不阻断播放
    return { list: [], needLogin: false }
  }
}

/** 字幕正文条目 */
export async function fetchSubtitleBody(url: string): Promise<{ from: number; to: number; content: string }[]> {
  const full = url.startsWith('//') ? `https:${url}` : url
  const text = await requestText(full)
  try {
    const json = JSON.parse(text) as { body?: { from: number; to: number; content: string }[] }
    return json.body ?? []
  } catch {
    return []
  }
}

/* ========================= UP 主空间 ========================= */

/** UP 主基本信息（无需 WBI） */
export async function fetchUpInfo(mid: number): Promise<UpSpace> {
  const data = await request<{
    card: {
      mid: string
      name: string
      face: string
      sign: string
      fans: number
      attention: number
      archive_count: number
      level_info?: { current_level: number }
    }
  }>('/x/web-interface/card', { mid })

  const c = data.card
  let fans = c.fans ?? 0
  let following = c.attention ?? 0
  let archives = c.archive_count ?? 0

  // card 接口的统计字段经常缺失/为 0，用关系统计接口补全粉丝数与关注数
  if (!fans || !following) {
    try {
      const stat = await request<{ following?: number; follower?: number }>('/x/relation/stat', {
        vmid: mid
      })
      fans = stat.follower ?? fans
      following = stat.following ?? following
    } catch {
      /* 忽略 */
    }
  }

  // 投稿数：card 接口的 archive_count 常为 0。
  // 用空间投稿接口第一页的 page.count 取真实总数（登录后可用）。
  // 放在这里只取 1 条（ps=1），代价很小，且结果可信。
  if (!archives) {
    try {
      const arc = await request<{ page?: { count?: number } }>(
        '/x/space/wbi/arc/search',
        { mid, pn: 1, ps: 1, order: 'pubdate', tid: 0, keyword: '' },
        { wbi: true }
      )
      archives = arc.page?.count ?? 0
    } catch {
      /* 风控时保持 0 */
    }
  }

  return {
    mid: Number(c.mid),
    name: c.name,
    face: normalizeCover(c.face),
    sign: c.sign ?? '',
    fans,
    following,
    archives,
    level: c.level_info?.current_level ?? 0
  }
}

/**
 * UP 主投稿视频。
 *
 * 说明：`/x/space/wbi/arc/search` 对未登录/异常指纹的请求会返回 -352/-412 风控。
 * 因此这里采用两级策略：
 *  1. 先走官方空间接口（登录后通常可用）；
 *  2. 失败时降级为"搜索 UP 名 + 按 mid 过滤"，并标记 degraded 供 UI 提示。
 *
 * 支持 keyword：该接口原生带 `keyword` 参数，可在 UP 主全部投稿内按标题搜索。
 * 传空字符串表示不筛选（正常列出全部投稿）。
 */
export async function fetchUpVideos(params: {
  mid: number
  page?: number
  order?: 'pubdate' | 'click' | 'stow'
  /**
   * 稿件标题关键词。
   *
   * `/x/space/wbi/arc/search` 原生支持 keyword 参数，服务端按标题模糊匹配，
   * 所以搜索是在 UP 主的**全部投稿**范围内进行，不是只搜当前页。
   * 空字符串 = 不筛选。
   */
  keyword?: string
}): Promise<{
  list: VideoCard[]
  page: { pageNum: number; pageSize: number; total: number }
  hasMore: boolean
  degraded: boolean
  reason?: string
}> {
  const page = params.page ?? 1
  const pageSize = 30
  const order = params.order ?? 'pubdate'
  // 关键词：去首尾空格后传空串表示不筛选（接口要求该参数必须存在）
  const keyword = (params.keyword ?? '').trim()

  try {
    const data = await request<{
      list: {
        vlist: {
          aid: number
          bvid: string
          title: string
          pic: string
          play: number
          video_review: number
          length: string
          created: number
          description?: string
          author: string
          mid: number
        }[]
      }
      page: { count: number; pn: number; ps: number }
    }>(
      '/x/space/wbi/arc/search',
      { mid: params.mid, pn: page, ps: pageSize, order, tid: 0, keyword },
      { wbi: true }
    )

    const list: VideoCard[] = (data.list?.vlist ?? []).map((v) => ({
      aid: v.aid,
      bvid: v.bvid,
      cid: 0,
      title: v.title,
      cover: normalizeCover(v.pic),
      duration: parseLength(v.length),
      pubdate: v.created,
      owner: { mid: v.mid, name: v.author },
      stat: { view: v.play, danmaku: v.video_review },
      desc: v.description
    }))

    const total = data.page?.count ?? 0
    return { list, page: { pageNum: page, pageSize, total }, hasMore: page * pageSize < total, degraded: false }
  } catch (err) {
    // ---- 降级：按 UP 名搜索再过滤 mid ----
    const info = await fetchUpInfo(params.mid).catch(() => null)
    const name = info?.name
    if (!name) {
      return {
        list: [],
        page: { pageNum: page, pageSize, total: 0 },
        hasMore: false,
        degraded: true,
        reason: (err as Error).message
      }
    }

    try {
      const orderMap: Record<string, string> = { pubdate: 'pubdate', click: 'click', stow: 'stow' }
      /* 降级路径说明：
       * 这里是用「UP 主名字」去全站搜索，再按 mid 过滤出该 UP 的稿件。
       * 若用户还指定了稿件关键词，把关键词拼进搜索词能提高命中率
       * （例如「大狸子 数码」），否则搜出来的全是该 UP 的热门稿件，
       * 翻很多页也不一定包含用户要的那条。
       */
      const searchKeyword = keyword ? `${name} ${keyword}` : name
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
        }[]
      }>(
        '/x/web-interface/wbi/search/type',
        {
          search_type: 'video',
          keyword: searchKeyword,
          page,
          page_size: pageSize,
          order: orderMap[order] ?? 'pubdate',
          duration: 0,
          tids: 0
        },
        { wbi: true }
      )

      const list: VideoCard[] = (data.result ?? [])
        .filter((v) => Number(v.mid) === params.mid)
        .map((v) => ({
          aid: v.aid,
          bvid: v.bvid,
          cid: 0,
          title: v.title.replace(/<[^>]+>/g, ''),
          cover: normalizeCover(v.pic),
          duration: parseLength(v.duration),
          pubdate: v.pubdate,
          owner: { mid: v.mid, name: v.author },
          stat: { view: v.play, danmaku: v.video_review },
          desc: v.description
        }))

      return {
        list,
        page: { pageNum: page, pageSize, total: 0 },
        hasMore: page < (data.numPages ?? 1),
        degraded: true,
        reason: 'B 站对 UP 主投稿接口做了风控，已降级为搜索结果；登录后可获得完整列表'
      }
    } catch {
      return {
        list: [],
        page: { pageNum: page, pageSize, total: 0 },
        hasMore: false,
        degraded: true,
        reason: 'B 站风控拦截了投稿列表，登录后可重试'
      }
    }
  }
}

/** "12:34" -> 秒 */
function parseLength(text: string): number {
  if (!text) return 0
  const p = text.split(':').map(Number)
  if (p.length === 2) return p[0] * 60 + p[1]
  if (p.length === 3) return p[0] * 3600 + p[1] * 60 + p[2]
  return 0
}

/** 新建收藏夹 */
export async function createFavFolder(params: {
  title: string
  privacy: 0 | 1
}): Promise<{ id: number; title: string }> {
  const csrf = await getCsrfToken()
  const data = await request<{ id: number; title: string }>(
    '/x/v3/fav/folder/add',
    {},
    { method: 'POST', body: { title: params.title, privacy: params.privacy, csrf } }
  )
  return { id: data.id, title: data.title }
}

/**
 * 修改收藏夹（标题 / 公开或私密）
 *
 * 重要：B 站 edit 接口即使返回 code:0，也不保证 privacy 真的改了
 * （实测：目标状态与当前一致时 attr 不变；偶尔服务端静默忽略）。
 * 因此写入后**回读校验**，不一致就抛错，避免 UI 显示「已设为私密」
 * 但官方实际仍是公开的假成功。
 */
export async function editFavFolder(params: {
  mediaId: number
  title: string
  privacy: 0 | 1
}): Promise<{ privacy: 0 | 1; attr?: number }> {
  const csrf = await getCsrfToken()
  const extras = await getWriteExtras()
  await request(
    '/x/v3/fav/folder/edit',
    {},
    {
      method: 'POST',
      body: {
        media_id: params.mediaId,
        title: params.title,
        privacy: params.privacy,
        csrf,
        ...extras
      }
    }
  )

  // 回读确认（B 站写入有短暂延迟，重试几次）
  let last: { privacy: 0 | 1; attr?: number } = { privacy: params.privacy === 1 ? 0 : 1 }
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 400 * (i + 1)))
    try {
      const info = await fetchFavFolderInfo(params.mediaId)
      last = { privacy: info.privacy, attr: info.attr }
      if (info.privacy === params.privacy) return last
    } catch {
      /* 回读失败继续重试 */
    }
  }

  throw new Error(
    `收藏夹隐私设置未生效（期望${params.privacy === 1 ? '私密' : '公开'}，实际${
      last.privacy === 1 ? '私密' : '公开'
    }）。可能是 B 站接口限制，请稍后重试。`
  )
}

/* ========================= 关注 ========================= */

/** 查询是否已关注某 UP（需要登录） */
export async function fetchFollowState(mid: number): Promise<{ following: boolean; attribute: number; follower?: number }> {
  const data = await request<{ attribute: number; follower?: number }>('/x/relation', { fid: mid })
  return {
    // attribute: 0 未关注 / 2 已关注 / 6 互关 / 128 拉黑
    following: data.attribute === 2 || data.attribute === 6,
    attribute: data.attribute,
    follower: data.follower
  }
}

/** 关注 / 取关 */
export async function setFollow(mid: number, follow: boolean): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/x/relation/modify',
    {},
    {
      method: 'POST',
      body: { fid: mid, act: follow ? 1 : 2, re_src: 11, csrf }
    }
  )
}

/** 关注列表 */
export async function fetchFollowings(params: {
  mid: number
  page?: number
  pageSize?: number
}): Promise<{
  list: { mid: number; name: string; face: string; sign: string }[]
  total: number
  hasMore: boolean
}> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 30
  const data = await request<{
    list?: {
      mid: number
      uname: string
      face: string
      sign: string
    }[]
    total?: number
  }>('/x/relation/followings', { vmid: params.mid, pn: page, ps: pageSize, order: 'desc' })

  const list = (data.list ?? []).map((u) => ({
    mid: u.mid,
    name: u.uname,
    face: normalizeCover(u.face),
    sign: u.sign ?? ''
  }))
  const total = data.total ?? 0
  return { list, total, hasMore: page * pageSize < total }
}

/* ========================= 动态流 ========================= */

interface RawDynamic {
  id_str: string
  type: string
  basic?: {
    /** 评论区的 oid（动态评论必须用这个 id，而不是 id_str） */
    comment_id_str?: string
    comment_type?: number
  }
  modules: {
    module_author?: { mid: number; name: string; face: string; pub_ts: number }
    module_dynamic?: {
      desc?: { text?: string } | null
      major?: {
        type?: string
        archive?: {
          aid: string
          bvid: string
          title: string
          cover: string
          duration_text?: string
          stat?: { play: string | number; danmaku: string | number }
        }
        draw?: { items?: { src: string }[] }
        /** 图文/专栏（opus）类型 */
        opus?: { summary?: { text?: string }; pics?: { url: string }[] }
      } | null
    }
    module_stat?: {
      comment?: { count: number }
      forward?: { count: number }
      /** status: true 表示当前登录用户已点赞 */
      like?: { count: number; status?: boolean }
    }
  }
}

function normalizeDynamic(raw: RawDynamic): DynamicItem {
  const author = raw.modules.module_author
  const dyn = raw.modules.module_dynamic
  const major = dyn?.major
  const stat = raw.modules.module_stat

  let kind: DynamicItem['kind'] = 'word'
  let video: DynamicItem['video']
  let images: string[] = []

  if (major?.type === 'MAJOR_TYPE_ARCHIVE' && major.archive) {
    kind = 'video'
    video = {
      bvid: major.archive.bvid,
      aid: Number(major.archive.aid),
      title: major.archive.title,
      cover: normalizeCover(major.archive.cover),
      duration: major.archive.duration_text ?? '',
      play: Number(major.archive.stat?.play ?? 0),
      danmaku: Number(major.archive.stat?.danmaku ?? 0)
    }
  } else if (major?.type === 'MAJOR_TYPE_DRAW' && major.draw?.items?.length) {
    kind = 'image'
    images = major.draw.items.slice(0, 9).map((i) => normalizeCover(i.src))
  } else if (major?.type === 'MAJOR_TYPE_OPUS') {
    kind = 'image'
    if (major.opus?.pics?.length) images = major.opus.pics.slice(0, 9).map((p) => normalizeCover(p.url))
  } else if (raw.type === 'DYNAMIC_TYPE_FORWARD') {
    kind = 'forward'
  }

  // 纯文字动态：正文可能在 desc.text 或 opus.summary.text
  const text = dyn?.desc?.text || major?.opus?.summary?.text || ''

  return {
    id: raw.id_str,
    // 动态评论必须使用 basic.comment_id_str 作为 oid
    commentOid: raw.basic?.comment_id_str,
    commentType: raw.basic?.comment_type,
    kind,
    author: {
      mid: author?.mid ?? 0,
      name: author?.name ?? '未知',
      face: normalizeCover(author?.face)
    },
    pubTime: author?.pub_ts ?? 0,
    text,
    images,
    video,
    stat: {
      comment: stat?.comment?.count ?? 0,
      forward: stat?.forward?.count ?? 0,
      like: stat?.like?.count ?? 0,
      /* module_stat.like.status 为 true 表示当前登录用户已点赞。
       * 之前没取这个字段，导致列表刷新后点赞按钮总是回到未点赞态，
       * 点第二次反而是取消点赞，用户看到的就是「点了没反应 / 点赞数倒退」。 */
      liked: Boolean(stat?.like?.status)
    }
  }
}

/**
 * 关注动态流（需要登录）。
 * @param offset 翻页游标，首页传空字符串
 */
export async function fetchDynamicFeed(params: {
  offset?: string
  type?: 'all' | 'video'
  /** 页码，需随 offset 递增推进 */
  page?: number
}): Promise<{ list: DynamicItem[]; offset: string; hasMore: boolean }> {
  const data = await request<{
    items?: RawDynamic[]
    offset?: string
    has_more?: boolean
  }>(
    '/x/polymer/web-dynamic/v1/feed/all',
    {
      type: params.type ?? 'all',
      // page 必须随 offset 递增，否则服务端会重复返回首页
      page: params.page ?? 1,
      offset: params.offset ?? '',
      timezone_offset: -480,
      platform: 'web',
      // 去掉 listOnlyfans 等过滤参数：它们会隐藏部分 UP 的动态
      features: 'itemOpusStyle,opusBigCover'
    },
    { wbi: true }
  )

  return {
    list: (data.items ?? []).map(normalizeDynamic),
    offset: data.offset ?? '',
    hasMore: Boolean(data.has_more)
  }
}

/** UP 主空间动态 */
export async function fetchSpaceDynamic(params: {
  mid: number
  offset?: string
  page?: number
}): Promise<{ list: DynamicItem[]; offset: string; hasMore: boolean }> {
  const data = await request<{
    items?: RawDynamic[]
    offset?: string
    has_more?: boolean
  }>(
    '/x/polymer/web-dynamic/v1/feed/space',
    {
      host_mid: params.mid,
      offset: params.offset ?? '',
      timezone_offset: -480,
      platform: 'web',
      features: 'itemOpusStyle,opusBigCover'
    },
    { wbi: true }
  )

  return {
    list: (data.items ?? []).map(normalizeDynamic),
    offset: data.offset ?? '',
    hasMore: Boolean(data.has_more)
  }
}

/**
 * 从视频详情返回的 ugc_season 归一为选集模型。
 * 若视频不属于合集，返回 null。
 */
export function normalizeSeason(raw: unknown): SeasonInfo | null {
  const s = raw as
    | {
        id: number
        title: string
        cover?: string
        ep_count?: number
        sections?: { episodes?: unknown[] }[]
      }
    | undefined
  if (!s || !s.sections) return null

  const episodes: SeasonEpisode[] = []
  for (const sec of s.sections) {
    for (const ep of sec.episodes ?? []) {
      const e = ep as {
        id: number
        aid: number
        bvid: string
        cid: number
        title: string
        arc?: { pic?: string; duration?: number }
        page?: { cid: number; part: string; duration: number }
        pages?: { cid: number; part: string; duration: number; page: number }[]
      }
      episodes.push({
        id: e.id,
        aid: e.aid,
        bvid: e.bvid,
        cid: e.page?.cid ?? e.cid,
        title: e.title,
        cover: normalizeCover(e.arc?.pic),
        duration: e.page?.duration ?? e.arc?.duration ?? 0,
        pages: (e.pages ?? []).map((p) => ({
          cid: p.cid,
          page: p.page,
          part: p.part,
          duration: p.duration
        }))
      })
    }
  }
  if (episodes.length === 0) return null
  return {
    id: s.id,
    title: s.title,
    cover: normalizeCover(s.cover),
    epCount: s.ep_count ?? episodes.length,
    episodes
  }
}

/** 单条动态详情（用于打开动态评论区） */
export async function fetchDynamicDetail(id: string): Promise<DynamicItem | null> {
  const data = await request<{ item?: RawDynamic }>('/x/polymer/web-dynamic/v1/detail', { id })
  if (!data.item) return null
  return normalizeDynamic(data.item)
}

/* ========================= 关注 / 粉丝列表 ========================= */

interface RawRelationUser {
  mid: number
  uname: string
  face: string
  sign?: string
  official_verify?: { type: number; desc: string }
  vip?: { status: number; vipType: number }
  attribute?: number
  mtime?: number
}

function normalizeRelationUser(u: RawRelationUser): FollowUser {
  return {
    mid: u.mid,
    name: u.uname,
    face: normalizeCover(u.face),
    sign: u.sign ?? '',
    official: u.official_verify?.desc || '',
    vip: Boolean(u.vip?.status),
    mtime: u.mtime
  }
}

/** 粉丝列表（v3 接口，支持分页） */
export async function fetchFollowers(params: {
  mid: number
  page?: number
  pageSize?: number
}): Promise<Paged<FollowUser>> {
  const page = params.page ?? 1
  const pageSize = params.pageSize ?? 50
  const data = await request<{
    total?: number
    list?: RawRelationUser[]
  }>('/x/relation/followers', {
    vmid: params.mid,
    pn: page,
    ps: pageSize,
    order: 'desc',
    order_type: 'attention'
  })
  const list = (data.list ?? []).map(normalizeRelationUser)
  const total = data.total ?? list.length
  return { list, page: { pageNum: page, pageSize, total }, hasMore: page * pageSize < total }
}

/** 批量关注 / 取关（逐个调用，返回成功与失败数量） */
export async function batchModifyFollowing(params: {
  mids: number[]
  follow: boolean
}): Promise<{ success: number; failed: number }> {
  let success = 0
  let failed = 0
  for (const mid of params.mids) {
    try {
      await setFollow(mid, params.follow)
      success++
    } catch {
      failed++
    }
    // 轻微间隔，避免触发风控
    await new Promise((r) => setTimeout(r, 350))
  }
  return { success, failed }
}

/** 批量移除粉丝 */
export async function removeFans(params: { mids: number[] }): Promise<{ success: number; failed: number }> {
  const csrf = await getCsrfToken()
  let success = 0
  let failed = 0
  for (const mid of params.mids) {
    try {
      await request(
        '/x/relation/modify',
        {},
        {
          method: 'POST',
          body: { fid: mid, act: 7, re_src: 11, csrf } as Record<string, string | number>
        }
      )
      success++
    } catch {
      failed++
    }
    await new Promise((r) => setTimeout(r, 350))
  }
  return { success, failed }
}

/* ========================= 动态点赞 ========================= */

/** 给动态点赞 / 取消点赞 */
export async function likeDynamic(params: { dynamicId: string; like: boolean }): Promise<void> {
  /* 未登录时必须提前拦住。
   *
   * 踩过的坑：动态点赞接口在未登录时返回的是 -400「参数错误」，
   * 而不是其他接口那样的 -101「账号未登录」。直接把这个 message
   * 透给用户，界面上只会弹一个莫名其妙的「参数错误」，完全看不出
   * 真实原因是没登录。
   *
   * 注意这里不能只查 SESSDATA 存不存在 —— 登录态失效后 Cookie 里
   * 往往还残留着旧的 SESSDATA（值是过期的），此时请求能发出去、
   * 但服务端仍然拒绝。所以要同时校验「有 SESSDATA」且「有 bili_jct」，
   * 并在拿到 -400 时兜底翻译成登录提示。 */
  const cookies = await getLoginCookies()
  if (!cookies.SESSDATA || !cookies.bili_jct) {
    throw new BiliApiError(-101, '请先登录后再点赞')
  }

  const csrf = await getCsrfToken()
  try {
    /* 这个接口的编码方式和其他写操作不同，务必照下面这样写：
     *
     *   URL 查询参数：csrf
     *   正文（Content-Type: application/json）：dyn_id_str、up
     *
     * 踩过的坑：一开始把 csrf / dyn_id_str / up 全放进表单体，
     * 接口返回 4100001「参数错误」。试遍 dyn_id、换 Referer、
     * 加 WBI 签名都没用 —— 真正的原因是 B 站要求 JSON 正文，
     * 表单编码会让它解析不到 dyn_id_str，于是报参数错误。
     * 参考：https://github.com/SocialSisterYi/bilibili-API-collect/blob/master/docs/dynamic/action.md */
    await request(
      '/x/dynamic/feed/dyn/thumb',
      { csrf },
      {
        method: 'POST',
        jsonBody: true,
        body: {
          dyn_id_str: params.dynamicId,
          // 0 切换 / 1 点赞 / 2 取消
          up: params.like ? 1 : 2,
          spmid: '333.1369.0.0',
          from_spmid: '333.999.0.0'
        } as Record<string, string | number>
      }
    )
  } catch (err) {
    /* 服务端用 -400「参数错误」表达「你这个请求不合法」，
     * 在点赞场景下最常见的原因就是登录态已失效。
     * 把原始 message 翻成用户能理解的话。 */
    if (err instanceof BiliApiError && err.code === -400) {
      throw new BiliApiError(-101, '登录状态已失效，请重新登录后再点赞')
    }
    throw err
  }
}

/* ============================================================
 * 直播弹幕发送
 * ============================================================ */

/**
 * 在直播间发送弹幕。
 *
 * 接口：POST /msg/send（B 站直播弹幕发送接口）
 * 需要登录 + csrf。之前客户端里这个输入框是写死 disabled 的，
 * 提示「暂未开放」——用户反馈不能发弹幕。
 *
 * @param roomId 直播间号
 * @param text   弹幕内容
 * @param color  颜色（十进制 RGB，默认白色）
 */
export async function sendLiveDanmaku(
  roomId: number,
  text: string,
  color = 16777215
): Promise<void> {
  const csrf = await getCsrfToken()
  const trimmed = text.trim()
  if (!trimmed) throw new BiliApiError(-400, '弹幕内容不能为空')
  // B 站直播弹幕限制 20 字
  if (trimmed.length > 20) throw new BiliApiError(-400, '弹幕最多 20 个字')

  await request(
    '/msg/send',
    {},
    {
      method: 'POST',
      body: {
        msg: trimmed,
        color,
        // 1 = 普通弹幕
        mode: 1,
        fontsize: 25,
        rnd: Math.floor(Date.now() / 1000),
        roomid: roomId,
        csrf,
        csrf_token: csrf
      }
    }
  )
}