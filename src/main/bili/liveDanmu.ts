/**
 * 直播弹幕 WebSocket 客户端。
 *
 * B 站直播弹幕走一套自定义的二进制协议（MQ），不是标准 JSON 消息：
 *
 *   头部 16 字节：
 *     0-3   uint32  封包总长（头部 + 正文）
 *     4-5   uint16  头部长度（固定 16）
 *     6-7   uint16  协议版本（0=无压缩 1=心跳/认证 2=zlib 3=brotli）
 *     8-11  uint32  操作码（2=心跳 3=心跳回复 5=普通包 7=认证 8=认证回复）
 *     12-15 uint32  序号
 *
 * 连接流程：
 *   1. 连上后 5 秒内发认证包（op=7，正文是 JSON，含 token）
 *   2. 收认证回复（op=8，code=0 即成功）
 *   3. 每 30 秒发一次心跳（op=2）
 *   4. 正常收普通包（op=5），正文可能是 zlib/brotli 压缩的多条消息
 *
 * 实测要点（踩过的坑）：
 *   - 必须设置 binaryType='arraybuffer'，否则拿到的 Blob 没法解析
 *   - getDanmuInfo 接口必须带 WBI 签名，否则 -352
 *   - ver=3 的包解压后还是一层「带头部的协议」，要再解一次
 */
import { EventEmitter } from 'events'
import zlib from 'zlib'
import WebSocket from 'ws'
import { fetchLiveDanmuConf } from './live'
import { getCookieHeader } from './http'
import type { LiveDanmuMsg, LiveRoomStats } from '../../shared/types'

const LIVE_WS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const HEARTBEAT_INTERVAL = 30_000
/** 超过这个时间没收到任何包就认为连接僵死，主动重连 */
const STALE_TIMEOUT = 75_000
const MAX_RECONNECT = 5

/** 操作码 */
const OP_HEARTBEAT = 2
const OP_HEARTBEAT_REPLY = 3
const OP_MESSAGE = 5
const OP_AUTH = 7
const OP_AUTH_REPLY = 8

interface Packet {
  ver: number
  op: number
  body: Buffer
}


function makePacket(op: number, body: string | Buffer, ver = 1): Buffer {
  const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
  const buf = Buffer.alloc(16 + bodyBuf.length)
  buf.writeUInt32BE(16 + bodyBuf.length, 0)
  buf.writeUInt16BE(16, 4)
  buf.writeUInt16BE(ver, 6)
  buf.writeUInt32BE(op, 8)
  buf.writeUInt32BE(1, 12)
  bodyBuf.copy(buf, 16)
  return buf
}

/** 拆一个下行包（可能含多个子包） */
function parsePackets(buf: Buffer): Packet[] {
  const out: Packet[] = []
  let pos = 0
  while (pos + 16 <= buf.length) {
    const total = buf.readUInt32BE(pos)
    const headerLen = buf.readUInt16BE(pos + 4)
    const ver = buf.readUInt16BE(pos + 6)
    const op = buf.readUInt32BE(pos + 8)
    if (total <= 0 || pos + total > buf.length) break
    out.push({ ver, op, body: buf.subarray(pos + headerLen, pos + total) })
    pos += total
  }
  return out
}

/**
 * 解压包正文。
 * ver=2 → zlib；ver=3 → brotli，且解压结果本身又是一层带头部的协议，需要再拆。
 */
function expandBody(ver: number, body: Buffer): Packet[] {
  if (ver === 2) {
    try {
      return parsePackets(zlib.inflateSync(body))
    } catch {
      return []
    }
  }
  if (ver === 3) {
    try {
      return parsePackets(zlib.brotliDecompressSync(body))
    } catch {
      return []
    }
  }
  return [{ ver, op: OP_MESSAGE, body }]
}

/** 从原始 JSON 命令里提取统一结构 */
function toMessage(cmd: string, j: Record<string, unknown>): LiveDanmuMsg | null {
  const ts = Date.now()

  switch (cmd) {
    case 'DANMU_MSG': {
      /* info 是个异构数组：
       *   info[1] = 弹幕文本
       *   info[2][1] = 用户名
       *   info[0][3] = 弹幕颜色（十进制）
       *   info[3] = 粉丝勋章数组（可选）
       *   info[2][2] = 用户 mid
       *   info[7] = 用户等级（可选） */
      const info = j.info as unknown[] | undefined
      if (!Array.isArray(info)) return null
      const text = String(info[1] ?? '')
      const userInfo = info[2] as unknown[] | undefined
      const meta = info[0] as unknown[] | undefined
      const medal = info[3] as unknown[] | undefined
      const uname = String(userInfo?.[1] ?? '')
      const uid = Number(userInfo?.[0] ?? 0)
      const color = Number(meta?.[3] ?? 0xffffff)
      // 部分新版本接口把用户信息挪到 info[15].user
      const extra = info[15] as { user?: { base?: { name?: string; face?: string } } } | undefined
      const face = extra?.user?.base?.face
      const isAdmin = Number(meta?.[2] ?? 0) === 1

      if (!text) return null
      return {
        type: 'danmaku',
        uname: uname || extra?.user?.base?.name || '',
        face,
        uid,
        text,
        color,
        medalName: medal ? String(medal[1] ?? '') : undefined,
        medalLevel: medal ? Number(medal[0] ?? 0) : undefined,
        isAdmin,
        ts
      }
    }

    case 'SEND_GIFT':
    case 'SEND_GIFT_V2': {
      const d = j.data as Record<string, unknown> | undefined
      if (!d) return null
      const num = Number(d.num ?? 1)
      const giftName = String(d.giftName ?? '礼物')
      return {
        type: 'gift',
        uname: String(d.uname ?? ''),
        uid: Number(d.uid ?? 0),
        face: d.face ? String(d.face) : undefined,
        text: `${giftName} × ${num}`,
        giftCount: num,
        giftPrice: Number(d.price ?? 0) / 1000,
        medalName: (d.medal_info as Record<string, unknown> | undefined)?.medal_name as string | undefined,
        medalLevel: (d.medal_info as Record<string, unknown> | undefined)?.medal_level as number | undefined,
        ts
      }
    }

    case 'SUPER_CHAT_MESSAGE': {
      const d = j.data as Record<string, unknown> | undefined
      if (!d) return null
      const userInfo = d.user_info as Record<string, unknown> | undefined
      return {
        type: 'superchat',
        uname: String(userInfo?.uname ?? ''),
        uid: Number(d.uid ?? 0),
        face: userInfo?.face ? String(userInfo.face) : undefined,
        text: String(d.message ?? ''),
        scPrice: Number(d.price ?? 0),
        medalName: (d.medal_info as Record<string, unknown> | undefined)?.medal_name as string | undefined,
        medalLevel: (d.medal_info as Record<string, unknown> | undefined)?.medal_level as number | undefined,
        ts
      }
    }

    case 'INTERACT_WORD':
    case 'INTERACT_WORD_V2': {
      const d = j.data as Record<string, unknown> | undefined
      if (!d) return null
      // msg_type: 1=进入 2=关注 3=分享 4=特别关注 5=互粉
      const msgType = Number(d.msg_type ?? 0)
      const map: Record<number, string> = {
        1: '进入了直播间',
        2: '关注了主播',
        3: '分享了直播间',
        4: '特别关注了主播',
        5: '互粉了'
      }
      const action = map[msgType]
      if (!action) return null
      return {
        type: 'enter',
        uname: String(d.uname ?? ''),
        uid: Number(d.uid ?? 0),
        text: action,
        medalName: (d.fans_medal as Record<string, unknown> | undefined)?.medal_name as string | undefined,
        medalLevel: (d.fans_medal as Record<string, unknown> | undefined)?.medal_level as number | undefined,
        ts
      }
    }

    case 'LIKE_INFO_V3_CLICK': {
      const d = j.data as Record<string, unknown> | undefined
      if (!d) return null
      return {
        type: 'like',
        uname: String(d.uname ?? ''),
        uid: Number(d.uid ?? 0),
        text: '为主播点赞了',
        ts
      }
    }

    case 'GUARD_BUY': {
      const d = j.data as Record<string, unknown> | undefined
      if (!d) return null
      const level = Number(d.guard_level ?? 0)
      const map: Record<number, string> = { 1: '总督', 2: '提督', 3: '舰长' }
      return {
        type: 'guard',
        uname: String(d.username ?? ''),
        uid: Number(d.uid ?? 0),
        text: `开通了${map[level] ?? '大航海'}（${Number(d.num ?? 1)} 个月）`,
        guardLevel: level,
        ts
      }
    }

    case 'NOTICE_MSG': {
      /* 全区广播（B 站叫「小电视」公告）。
       *
       * 这不是本房间的弹幕，而是全站级别的播报：某个主播收到了大额礼物 /
       * 有人上了舰，B 站就把这条广播推给**所有**直播间。典型文案：
       *   「投喂1个浪漫城堡，点击前往TA的房间吧！」
       * 原样塞进弹幕流会让人误以为是本房间观众发的，很困惑。
       *
       * 关键字段：
       *   msg_common  通用文案（可能含 HTML 标签）
       *   msg_self    主播本人视角的文案
       *   msg_type    8=礼物播报，其它值多为活动/运营
       *   business_id 业务线标识
       *   roomid      来源房间号（点击跳转用）
       *   uname       来源主播昵称
       *   real_roomid 真实房间号（部分场景 roomid 是短号）
       */
      const d = j as Record<string, unknown>
      const text = String(d.msg_common ?? d.msg_self ?? '').replace(/<[^>]+>/g, '').trim()
      if (!text) return null

      const msgType = Number(d.msg_type ?? 0)
      const businessId = Number(d.business_id ?? 0)
      const rawRoomId = Number(d.real_roomid ?? d.roomid ?? 0)

      /* 归类。
       *  - 礼物播报：msg_type=8，或文案里出现「投喂/赠送/礼物」
       *  - 上舰播报：文案里出现「舰长/提督/总督/大航海」
       *  - 其余当活动公告 */
      let noticeKind: 'gift' | 'guard' | 'activity' | 'other' = 'other'
      if (/舰长|提督|总督|大航海/.test(text)) noticeKind = 'guard'
      else if (msgType === 8 || /投喂|赠送|礼物|小电视|打赏/.test(text)) noticeKind = 'gift'
      else if (businessId > 0) noticeKind = 'activity'

      return {
        type: 'notice',
        uname: '',
        text,
        noticeKind,
        noticeRoomId: rawRoomId > 0 ? rawRoomId : undefined,
        noticeAnchor: d.uname ? String(d.uname) : undefined,
        ts
      }
    }

    case 'WATCHED_CHANGE': {
      /* 「看过 N 人」不进弹幕流。
       *
       * 踩过的坑：这个事件被当成普通弹幕渲染，而 B 站会持续推送它
       * （人数一直在涨，每秒都是新数值），于是侧栏里「看过 xxx」会一条
       * 接一条地刷屏，把真正的弹幕全冲走了。
       *
       * 去重也救不了：去重 key 用「秒」做粒度，而每秒的 num 都不同，
       * 永远命中不了。正确做法是把它归到统计数据（stats.watched），
       * 由界面顶部的信息栏展示一次，而不是塞进弹幕列表。 */
      return null
    }

    default:
      return null
  }
}

/**
 * 一个直播间的弹幕连接。
 *
 * 事件：
 *   'message' (msg: LiveDanmuMsg)   —— 解析后的弹幕/礼物/进场等
 *   'stats'   (stats: LiveRoomStats) —— 在线人气变化
 *   'status'  (state: 'connecting'|'open'|'closed'|'error', detail?: string)
 */
export class LiveDanmuClient extends EventEmitter {
  private roomId: number
  private ws: WebSocket | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private staleTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectCount = 0
  private closedByUser = false
  private stats: LiveRoomStats = { online: 0, watched: 0, liked: 0 }
  private lastPacketAt = 0
  /** 弹幕去重：B 站偶尔会重发同一批包 */
  private seen = new Set<string>()

  constructor(roomId: number) {
    super()
    this.roomId = roomId
  }

  /** 建立连接 */
  async connect(): Promise<void> {
    this.closedByUser = false
    this.emit('status', 'connecting')

    let conf: Awaited<ReturnType<typeof fetchLiveDanmuConf>>
    try {
      conf = await fetchLiveDanmuConf(this.roomId)
    } catch (err) {
      this.emit('status', 'error', (err as Error).message)
      this.scheduleReconnect()
      return
    }

    /* 认证包必须带真实 uid。
     *
     * 踩过的坑：一直传 uid: 0（匿名），结果连接能 open、认证包发出去了，
     * 但服务端不回认证回复，直接 1006 断开。
     *
     * 原因是从登录态拿到的 token 与匿名 uid 不匹配 —— B 站按 token 绑定的
     * 会话校验 uid，对不上就静默踢掉。改成从 Cookie 的 DedeUserID 取真实
     * uid 后认证立刻返回 {"code":0}。
     */
    const cookie = await getCookieHeader()
    const uidMatch = /DedeUserID=(\d+)/.exec(cookie)
    const uid = uidMatch ? Number(uidMatch[1]) : 0

    // 逐个节点尝试，任意一个连上就行。
    // 失败时把每个节点的具体原因收集起来 —— 只说「全部失败」没法排查。
    let connected = false
    const errors: string[] = []
    for (const h of conf.hosts) {
      if (this.closedByUser) return
      const r = await this.tryHost(h.host, h.wssPort, conf.token, cookie, uid)
      if (r.ok) {
        connected = true
        break
      }
      errors.push(`${h.host}:${h.wssPort} ${r.error ?? '连接失败'}`)
    }

    if (!connected) {
      // 只展示前两条，避免 toast 太长
      const brief = errors.slice(0, 2).join('；') + (errors.length > 2 ? ` 等 ${errors.length} 个节点` : '')
      this.emit('status', 'error', `所有弹幕服务器均连接失败（${brief}）`)
      this.scheduleReconnect()
    }
  }

  private tryHost(host: string, port: number, token: string, cookie: string, uid: number): Promise<{ ok: boolean; error?: string }> {
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      const url = `wss://${host}:${port}/sub`
      let settled = false

      const finish = (ok: boolean, error?: string): void => {
        if (settled) return
        settled = true
        resolve({ ok, error })
      }

      /* 用 ws 库而不是全局 WebSocket。
       *
       * 原因：Electron 33 主进程跑的是 Node 20.18，那里 WebSocket 还不是
       * 全局对象（Node 20 需要 --experimental-websocket 标志才会挂到 globalThis）。
       * 用 new WebSocket() 会直接抛 ReferenceError，被下面的 catch 吞掉，
       * 表现成「所有弹幕服务器均连接失败」。
       *
       * ws 是 Node 生态里最成熟的 WebSocket 实现，二进制直接给 Buffer，
       * 不需要再处理 Blob 转 ArrayBuffer 那一层。 */
      let ws: WebSocket
      try {
        ws = new WebSocket(url, {
          headers: {
            'User-Agent': LIVE_WS_UA,
            Origin: 'https://live.bilibili.com',
            ...(cookie ? { Cookie: cookie } : {})
          },
          handshakeTimeout: 8000
        })
      } catch {
        finish(false, 'WebSocket 构造失败')
        return
      }
      this.ws = ws

      const openTimer = setTimeout(() => {
        try {
          ws.terminate()
        } catch {
          /* 忽略 */
        }
        finish(false, '连接超时')
      }, 9000)

      ws.on('open', () => {
        clearTimeout(openTimer)
        try {
          ws.send(
            makePacket(
              OP_AUTH,
              JSON.stringify({
                uid,
                roomid: this.roomId,
                protover: 3,
                platform: 'web',
                type: 2,
                key: token
              })
            )
          )
        } catch {
          finish(false, '发送认证包失败')
        }
      })

      ws.on('message', (data: Buffer) => {
        this.lastPacketAt = Date.now()
        this.touchStaleTimer()

        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
        for (const p of parsePackets(buf)) {
          if (p.op === OP_AUTH_REPLY) {
            let code = -1
            try {
              code = Number((JSON.parse(p.body.toString('utf8')) as { code?: number }).code ?? -1)
            } catch {
              code = -1
            }
        if (code === 0) {
              this.reconnectCount = 0
              this.emit('status', 'open')
              this.startHeartbeat()
              finish(true)
            } else {
              try {
                ws.close()
              } catch {
                /* 忽略 */
              }
              finish(false, '认证被拒绝 code=' + code)
            }
          } else if (p.op === OP_HEARTBEAT_REPLY) {
            // 心跳回复的正文是 4 字节人气值
            if (p.body.length >= 4) {
              this.stats = { ...this.stats, online: p.body.readUInt32BE(0) }
              this.emit('stats', { ...this.stats })
            }
          } else if (p.op === OP_MESSAGE) {
            this.handleMessagePackets(expandBody(p.ver, p.body))
          }
        }
      })

      ws.on('error', (err: Error) => {
        clearTimeout(openTimer)
        console.error('[liveDanmu] ws error:', err.message)
        finish(false, 'ws error: ' + err.message)
      })

      // 握手阶段返回非 101 时 ws 会发这个事件，错误信息比 error 更具体
      ws.on('unexpected-response', (_req, res) => {
        console.error('[liveDanmu] unexpected response:', res.statusCode, res.statusMessage)
        clearTimeout(openTimer)
        finish(false, 'HTTP ' + res.statusCode)
      })

      ws.on('close', (code: number, reason: Buffer) => {
        console.error('[liveDanmu] close:', code, reason?.toString())
        clearTimeout(openTimer)
        this.stopHeartbeat()
        this.emit('status', 'closed')
        if (!settled) {
          finish(false, 'close code=' + code + (reason?.length ? ' ' + reason.toString().slice(0, 60) : ''))
        } else if (!this.closedByUser) {
          this.scheduleReconnect()
        }
      })
    })
  }

  /** 处理一批（已解压的）消息包 */
  private handleMessagePackets(packets: Packet[]): void {
    for (const p of packets) {
      let json: Record<string, unknown>
      try {
        json = JSON.parse(p.body.toString('utf8')) as Record<string, unknown>
      } catch {
        continue
      }

      const rawCmd = json.cmd
      if (typeof rawCmd !== 'string') continue
      // 形如 "DANMU_MSG:4:0:2:2:2:0" 的带参命令，取冒号前部分
      const cmd = rawCmd.split(':')[0]

      // 在线人数单独处理
      if (cmd === 'ONLINE_RANK_COUNT' || cmd === 'ONLINE_RANK_V2') {
        const d = json.data as { count?: number } | undefined
        if (d?.count != null) {
          this.stats = { ...this.stats, online: d.count }
          this.emit('stats', { ...this.stats })
        }
        continue
      }
      if (cmd === 'LIKE_INFO_V3_UPDATE') {
        const d = json.data as { click_count?: number } | undefined
        if (d?.click_count != null) {
          this.stats = { ...this.stats, liked: d.click_count }
          this.emit('stats', { ...this.stats })
        }
        continue
      }
      /* 「看过 N 人」属于统计数据，不是弹幕。
       * B 站会高频推送这个事件（人数持续增长），如果放进弹幕流会刷屏。
       * 这里只更新 stats.watched，由界面顶部的信息栏展示。 */
      if (cmd === 'WATCHED_CHANGE') {
        const d = json.data as { num?: number } | undefined
        if (d?.num != null && d.num !== this.stats.watched) {
          this.stats = { ...this.stats, watched: d.num }
          this.emit('stats', { ...this.stats })
        }
        continue
      }

      const msg = toMessage(cmd, json)
      if (!msg) continue

      // 简单去重：同用户同内容同秒内只留一条
      const key = `${msg.type}|${msg.uid}|${msg.text}|${Math.floor(msg.ts / 1000)}`
      if (this.seen.has(key)) continue
      this.seen.add(key)
      if (this.seen.size > 500) {
        // 防内存膨胀：清掉一半
        const arr = [...this.seen]
        this.seen = new Set(arr.slice(arr.length / 2))
      }

      this.emit('message', msg)
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    const beat = (): void => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
      try {
        this.ws.send(makePacket(OP_HEARTBEAT, ''))
      } catch {
        /* 忽略 */
      }
    }
    beat()
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_INTERVAL)
    this.touchStaleTimer()
  }

  /** 长时间没收到包就重连（B 站会悄悄断流但不发 close） */
  private touchStaleTimer(): void {
    if (this.staleTimer) clearTimeout(this.staleTimer)
    this.staleTimer = setTimeout(() => {
      if (this.closedByUser) return
      try {
        this.ws?.terminate()
      } catch {
        /* 忽略 */
      }
    }, STALE_TIMEOUT)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.staleTimer) {
      clearTimeout(this.staleTimer)
      this.staleTimer = null
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return
    if (this.reconnectCount >= MAX_RECONNECT) {
      this.emit('status', 'error', '重连次数已达上限')
      return
    }
    this.reconnectCount++
    const delay = Math.min(30_000, 2000 * Math.pow(2, this.reconnectCount - 1))
    setTimeout(() => {
      if (!this.closedByUser) void this.connect()
    }, delay)
  }

  /** 主动断开 */
  close(): void {
    this.closedByUser = true
    this.stopHeartbeat()
    try {
      this.ws?.terminate()
    } catch {
      /* 忽略 */
    }
    this.ws = null
    this.removeAllListeners()
  }
}

/** 当前活跃的客户端（按房间号），避免同一房间重复连接 */
const clients = new Map<number, LiveDanmuClient>()

export function getOrCreateDanmuClient(roomId: number): LiveDanmuClient {
  let c = clients.get(roomId)
  if (!c) {
    c = new LiveDanmuClient(roomId)
    clients.set(roomId, c)
  }
  return c
}

export function closeDanmuClient(roomId: number): void {
  const c = clients.get(roomId)
  if (c) {
    c.close()
    clients.delete(roomId)
  }
}

export function closeAllDanmuClients(): void {
  for (const [id, c] of clients) {
    c.close()
    clients.delete(id)
  }
}
