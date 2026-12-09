/**
 * 消息系统：私信 / 回复我的 / @我的 / 收到的赞
 */
import { getLoginCookies, request } from './http'
import { getCsrfToken } from './user'
import { normalizeCover } from './content'
import type {
  MsgSession,
  MsgItem,
  ReplyMsg,
  AtMsg,
  LikeMsg,
  MsgUnread
} from '../../shared/types'

/* ========================= 未读数 ========================= */

export async function fetchMsgUnread(): Promise<MsgUnread> {
  try {
    const data = await request<{
      reply?: number
      at?: number
      like?: number
      sys_msg?: number
      chat?: number
      up?: number
      recv_reply?: number
      recv_like?: number
      recv_at?: number
    }>('/x/msgfeed/unread', {})
    return {
      reply: data.reply ?? data.recv_reply ?? 0,
      at: data.at ?? data.recv_at ?? 0,
      like: data.like ?? data.recv_like ?? 0,
      sys: data.sys_msg ?? 0,
      chat: data.chat ?? 0
    }
  } catch {
    return { reply: 0, at: 0, like: 0, sys: 0, chat: 0 }
  }
}

/* ========================= 回复我的 ========================= */

/**
 * 回复我的。
 *
 * B 站真实字段（/x/msgfeed/reply）：
 *  - 回复正文：item.source_content
 *  - 被回复的原评论：item.root_reply_content
 *  - 时间：reply_time（不是 reply.ctime，旧代码读错导致时间恒为 0）
 *  - 内容 id：item.subject_id（不是 item.oid，旧代码读错导致跳转失效）
 *  - 定位用：item.target_id
 */
export async function fetchReplyMsgs(params: {
  page?: number
}): Promise<{ list: ReplyMsg[]; hasMore: boolean }> {
  const data = await request<{
    items?: {
      id: number
      user: { mid: number; nickname: string; avatar: string }
      item: {
        type: string
        /** 内容 id（视频 aid / 动态 id），用于跳转 */
        subject_id?: number
        business_id?: number
        business?: string
        title?: string
        uri?: string
        /** 对方回复的正文 */
        source_content?: string
        /** 被回复的原评论 */
        root_reply_content?: string
        target_id?: number
        source_id?: number
        root_id?: number
      }
      reply_time?: number
      counts?: number
      is_multi?: number
    }[]
    has_more?: boolean
  }>('/x/msgfeed/reply', {
    platform: 'web',
    build: 0,
    mobi_app: 'web',
    pn: params.page ?? 1,
    ps: 20
  })

  const list: ReplyMsg[] = (data.items ?? []).map((it) => ({
    id: it.id,
    user: {
      mid: it.user?.mid ?? 0,
      name: it.user?.nickname ?? '未知用户',
      face: normalizeCover(it.user?.avatar)
    },
    // 对方回复我的正文
    content: it.item?.source_content ?? '',
    // 时间字段是 reply_time
    ctime: it.reply_time ?? 0,
    title: it.item?.title ?? '',
    // 我原来那条评论的内容
    sourceContent: it.item?.root_reply_content ?? '',
    oid: it.item?.subject_id ?? 0,
    targetId: it.item?.target_id ?? 0,
    businessId: it.item?.business_id ?? 1,
    uri: it.item?.uri ?? ''
  }))
  // 注意：/x/msgfeed/reply 服务端只返回最新一页（实测 pn / cursor / offset
  // 全部无效，永远返回同一批数据），因此不支持翻页。
  // 这里恒返回 false，避免 UI 无限追加重复内容。
  return { list, hasMore: false }
}

/* ========================= @我的 ========================= */

/**
 * @我的。
 *
 * B 站真实字段（/x/msgfeed/at）：
 *  - 时间：at_time（旧代码用了 at_time 是对的，但 oid 读错）
 *  - 内容 id：item.subject_id
 *  - 正文：item.source_content
 *  - @ 到的人：item.at_details[]
 */
export async function fetchAtMsgs(params: {
  page?: number
}): Promise<{ list: AtMsg[]; hasMore: boolean }> {
  const data = await request<{
    items?: {
      id: number
      user: { mid: number; nickname: string; avatar: string }
      item: {
        type: string
        subject_id?: number
        business_id?: number
        business?: string
        title?: string
        uri?: string
        source_content?: string
        target_id?: number
        source_id?: number
        root_id?: number
        at_details?: { mid: number; nickname: string; avatar: string }[]
      }
      at_time?: number
      is_multi?: number
    }[]
    has_more?: boolean
  }>('/x/msgfeed/at', {
    platform: 'web',
    build: 0,
    mobi_app: 'web',
    pn: params.page ?? 1,
    ps: 20
  })

  const list: AtMsg[] = (data.items ?? []).map((it) => ({
    id: it.id,
    user: {
      mid: it.user?.mid ?? 0,
      name: it.user?.nickname ?? '未知用户',
      face: normalizeCover(it.user?.avatar)
    },
    content: it.item?.source_content ?? '',
    ctime: it.at_time ?? 0,
    title: it.item?.title ?? '',
    oid: it.item?.subject_id ?? 0,
    targetId: it.item?.target_id ?? 0,
    businessId: it.item?.business_id ?? 1,
    uri: it.item?.uri ?? ''
  }))
  // 同 reply：该接口不支持翻页，恒返回 false
  return { list, hasMore: false }
}

/* ========================= 收到的赞 ========================= */

/**
 * 收到的赞。
 *
 * B 站真实结构（/x/msgfeed/like）与回复/@ 不同，数据嵌套在：
 *   data.total.items[]   —— 全部点赞记录
 *   data.latest.items[]  —— 最近未读的点赞
 * 旧代码直接读 data.items 所以永远为空。
 *
 * 单条结构：
 *   { id, users: [{mid,nickname,avatar}], item: {...}, counts, like_time }
 */
export async function fetchLikeMsgs(params: {
  page?: number
}): Promise<{ list: LikeMsg[]; hasMore: boolean }> {
  const data = await request<{
    latest?: { items?: unknown[]; last_view_at?: number }
    total?: {
      cursor?: { is_end?: boolean; id?: number; time?: number }
      items?: {
        id: number
        users?: { mid: number; nickname: string; avatar: string }[]
        user?: { mid: number; nickname: string; avatar: string }
        item: {
          type: string
          subject_id?: number
          business_id?: number
          business?: string
          title?: string
          uri?: string
          source_content?: string
          target_id?: number
        }
        counts?: number
        like_time?: number
      }[]
    }
  }>('/x/msgfeed/like', {
    platform: 'web',
    build: 0,
    mobi_app: 'web',
    pn: params.page ?? 1,
    ps: 20
  })

  const rawItems = data.total?.items ?? []

  const list: LikeMsg[] = rawItems.map((it) => {
    const users = it.users ?? (it.user ? [it.user] : [])
    return {
      id: it.id,
      users: users.map((u) => ({
        mid: u.mid,
        name: u.nickname,
        face: normalizeCover(u.avatar)
      })),
      count: it.counts ?? users.length,
      ctime: it.like_time ?? 0,
      title: it.item?.title ?? '',
      sourceContent: it.item?.source_content ?? '',
      oid: it.item?.subject_id ?? 0,
      targetId: it.item?.target_id ?? 0,
      businessId: it.item?.business_id ?? 1,
      uri: it.item?.uri ?? ''
    }
  })

  // cursor.is_end 为 true 表示没有更多。
  // 实测该接口的 cursor 不能作为请求参数翻页，所以恒返回 false，
  // 避免 UI 重复追加同一批数据。
  return { list, hasMore: false }
}

/* ========================= 私信 ========================= */

/**
 * 从私信 content 中提取可读预览文本。
 *
 * B 站私信 content 按 msg_type 有不同结构（实测）：
 *  - 1  普通文本：{"content":"你好"}
 *  - 10 系统通知：{"title":"登录操作通知","text":"...","modules":[...]}
 *  - 11 分享卡片：{"title":"视频标题","bvid":"BV1xx","cover":"..."}（视频/专栏/动态分享）
 *  - 其他：图片、表情等
 *
 * 直接展示原始 JSON 会很难看，必须按类型解析。
 */
function extractMsgPreview(content?: string, msgType?: number): string {
  if (!content) return ''
  const trimmed = content.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return trimmed

  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    return trimmed
  }

  const str = (k: string): string => (typeof obj[k] === 'string' ? (obj[k] as string) : '')

  // 分享卡片（视频 / 专栏 / 动态）：显示 [分享] 标题
  if (msgType === 11 || obj.bvid || obj.rid) {
    const title = str('title') || str('desc')
    if (title) return `[分享] ${title}`
    // 无标题时按 type_ 区分类型（8=视频，其他可能是专栏/动态/直播）
    const t = typeof obj.type_ === 'number' ? obj.type_ : -1
    if (t === 8) return '[分享] 视频'
    if (t === 1) return '[分享] 动态'
    if (t === 12) return '[分享] 专栏'
    if (t === 3) return '[分享] 直播'
    if (t === 2) return '[分享] 音频'
    // 兜底：有封面就当视频
    if (obj.cover) return '[分享] 视频'
    return '[分享内容]'
  }

  // 系统通知卡片
  if (msgType === 10) {
    const title = str('title')
    const text = str('text')
    if (title && text) return `[${title}] ${text}`
    if (title) return `[${title}]`
    if (text) return text
    return '[系统通知]'
  }

  // 普通文本私信
  const c = str('content')
  if (c) return c

  // 图片
  if (obj.url || obj.img_url) return '[图片]'
  // 表情包
  if (obj.emoticon_unique || obj.emoji) return '[表情]'

  const desc = str('desc')
  if (desc) return desc
  return '[消息]'
}

/** 私信接口所在域名（与 api.bilibili.com 不同） */
const VC_HOST = 'https://api.vc.bilibili.com'

/**
 * 批量获取用户昵称与头像。
 *
 * 会话列表接口只返回 talker_id，没有 account_info（只有官方系统号才有），
 * 因此需要额外查询。B 站没有可用的批量 card 接口（mids= 参数返回 -400），
 * 只能并发单个请求。这里限制并发数并做失败兜底，避免拖慢列表。
 */
async function fetchUserCards(
  mids: number[]
): Promise<Map<number, { name: string; face: string }>> {
  const out = new Map<number, { name: string; face: string }>()
  const uniq = [...new Set(mids)].filter((m) => m > 0)
  if (uniq.length === 0) return out

  // 分批并发，每批 8 个，避免触发风控
  const BATCH = 8
  for (let i = 0; i < uniq.length; i += BATCH) {
    const chunk = uniq.slice(i, i + BATCH)
    await Promise.all(
      chunk.map(async (mid) => {
        try {
          const data = await request<{
            card?: { mid?: string; name?: string; face?: string }
          }>('/x/web-interface/card', { mid })
          const card = data.card
          if (card?.name) {
            out.set(mid, {
              name: card.name,
              face: normalizeCover(card.face)
            })
          }
        } catch {
          /* 单个失败忽略，后面用默认名兜底 */
        }
      })
    )
  }
  return out
}

/**
 * 私信会话列表。
 *
 * 正确接口在 api.vc.bilibili.com 域下：
 *   /session_svr/v1/session_svr/get_sessions
 * 旧代码请求 api.bilibili.com 的同名路径，全部 404。
 *
 * 单条结构：
 *   { talker_id, session_ts, unread_count, last_msg:{content,timestamp,msg_type} }
 * 注意：普通用户会话没有 account_info，需要另查 card 接口。
 */
export async function fetchMsgSessions(params: {
  page?: number
  /** 翻页游标：上一页最小 session_ts（微秒） */
  endTs?: number
}): Promise<{ list: MsgSession[]; hasMore: boolean }> {
  const data = await request<{
    session_list?: {
      talker_id: number
      session_ts: number
      unread_count: number
      last_msg?: { content?: string; timestamp?: number; msg_type?: number }
      account_info?: { name: string; face: string }
    }[]
    has_more?: number
  }>(
    '/session_svr/v1/session_svr/get_sessions',
    {
      session_type: 1,
      group_fold: 1,
      unfollow_fold: 0,
      sort_rule: 2,
      build: 0,
      mobi_app: 'web',
      platform: 'web',
      ...(params.endTs ? { end_ts: params.endTs } : {})
    },
    { host: VC_HOST }
  )

  const raw = data.session_list ?? []

  // 收集缺少 account_info 的普通用户 mid，批量补全昵称/头像
  const needMids = raw
    .filter((s) => !s.account_info?.name)
    .map((s) => s.talker_id)
  const cards = await fetchUserCards(needMids)

  const list: MsgSession[] = raw.map((s) => {
    const card = cards.get(s.talker_id)
    return {
      talkerId: s.talker_id,
      name: s.account_info?.name || card?.name || `用户${s.talker_id}`,
      face: normalizeCover(s.account_info?.face) || card?.face || '',
      lastText: extractMsgPreview(s.last_msg?.content, s.last_msg?.msg_type),
      // session_ts 是微秒（1796210594113720），last_msg.timestamp 是秒
      lastTs: s.last_msg?.timestamp ?? Math.floor((s.session_ts ?? 0) / 1000000),
      unread: s.unread_count ?? 0,
      sessionTs: s.session_ts ?? 0
    }
  })
  return { list, hasMore: Boolean(data.has_more) }
}

/**
 * 与某人的私信历史。
 *
 * 正确接口同样在 api.vc.bilibili.com：
 *   /svr_sync/v1/svr_sync/fetch_session_msgs
 */
export async function fetchMsgHistory(params: {
  talkerId: number
  endSeqno?: number
}): Promise<{ list: MsgItem[]; hasMore: boolean }> {
  const cookies = await getLoginCookies()
  const selfMid = Number(cookies.DedeUserID ?? 0)

  const data = await request<{
    messages?: {
      msg_key: number
      timestamp: number
      content?: string
      msg_type?: number
      sender_uid: number
      receiver_id: number
      msg_seqno?: number
    }[]
    has_more?: number
  }>(
    '/svr_sync/v1/svr_sync/fetch_session_msgs',
    {
      talker_id: params.talkerId,
      session_type: 1,
      size: 30,
      end_seqno: params.endSeqno ?? 0,
      begin_seqno: 0,
      build: 0,
      mobi_app: 'web',
      platform: 'web'
    },
    { host: VC_HOST }
  )

  const list: MsgItem[] = (data.messages ?? [])
    .map((m) => ({
      id: String(m.msg_key),
      text: extractMsgPreview(m.content, m.msg_type),
      ctime: m.timestamp ?? 0,
      isSelf: m.sender_uid === selfMid,
      senderMid: m.sender_uid,
      seqno: m.msg_seqno
    }))
    .sort((a, b) => a.ctime - b.ctime)

  return { list, hasMore: Boolean(data.has_more) }
}

/**
 * 发送私信。
 * web 端发私信接口在 api.vc.bilibili.com 域下。
 */
export async function sendPrivateMsg(params: { talkerId: number; text: string }): Promise<void> {
  const csrf = await getCsrfToken()
  await request(
    '/web_im/v1/web_im/send_msg',
    {},
    {
      host: VC_HOST,
      method: 'POST',
      body: {
        msg_type: 1,
        msg_content: JSON.stringify({ content: params.text }),
        receiver_id: params.talkerId,
        receiver_type: 1,
        csrf
      } as Record<string, string | number>
    }
  )
}
