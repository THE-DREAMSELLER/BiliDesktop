/**
 * 直播页：分区浏览 + 房间列表 + HLS 播放 + 实时弹幕。
 *
 * 播放用 hls.js（B 站直播默认给 m3u8）。个别房间只有 FLV，
 * 此时退回原生 video（Electron 自带 FLV 支持有限，所以优先 HLS）。
 *
 * 弹幕由主进程的 WebSocket 客户端推送，这里只负责渲染。
 * 之所以不在渲染进程直连，是因为要解 zlib/brotli 压缩包，
 * 而且页面切走时渲染进程会被节流，容易掉线。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useApp } from '../lib/context'
import { formatCount } from '../lib/format'
import { Spinner, GridSkeleton } from '../components/ui'
import { LivePlayer } from '../components/LivePlayer'
import type { LivePlayerHandle } from '../components/LivePlayer'
import styles from './Live.module.css'
import type {
  LiveArea,
  LiveRoom,
  LivePlayInfo,
  LiveDanmuMsg,
  LiveRoomStats,
  EmoteMap
} from '../../../shared/types'
import { preloadEmotes, splitDanmaku } from '../lib/emote'

const MAX_DANMAKU = 200

function unwrap<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error)
  return r.data
}

/** 十进制颜色转 CSS */
function colorOf(n?: number): string {
  if (n == null) return '#fff'
  return `#${n.toString(16).padStart(6, '0')}`
}

export function LivePage(): JSX.Element {
  const [params, setParams] = useSearchParams()
  const { toast } = useApp()

  /* ---------- 列表 ---------- */
  const [areas, setAreas] = useState<LiveArea[]>([])
  const [rooms, setRooms] = useState<LiveRoom[]>([])
  const [loading, setLoading] = useState(true)
  const [activeArea, setActiveArea] = useState<number | null>(null)
  const [activeSub, setActiveSub] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)

  /* ---------- 播放 ---------- */
  const roomIdFromUrl = Number(params.get('room') || 0)
  const [playingRoom, setPlayingRoom] = useState<number>(roomIdFromUrl)
  const [playInfo, setPlayInfo] = useState<LivePlayInfo | null>(null)
  const [playError, setPlayError] = useState('')
  const [roomMeta, setRoomMeta] = useState<{
    title: string
    uname: string
    face: string
    cover: string
    areaName: string
    description: string
    attention: number
    liveStatus: number
    uid: number
  } | null>(null)
  const [stats, setStats] = useState<LiveRoomStats>({ online: 0, watched: 0, liked: 0 })
  const [connState, setConnState] = useState<string>('')

  /* ---------- 弹幕 ---------- */
  const [messages, setMessages] = useState<LiveDanmuMsg[]>([])
  /** 官方表情映射表（弹幕文本标记 → 图片 URL） */
  const [emotes, setEmotes] = useState<EmoteMap | null>(null)
  const [danmakuOn, setDanmakuOn] = useState(true)
  /* 精简模式默认开启。
   * 热门直播间里「xxx 进入了直播间」「xxx 为主播点赞了」这类事件量极大，
   * 会瞬间把真正的弹幕冲走，所以默认只显示弹幕/礼物/上舰/SC/公告。
   * 想看全部互动的用户可以点「精简」切回完整模式。 */
  const [compact, setCompact] = useState(true)
  const [input, setInput] = useState('')

  const listRef = useRef<HTMLDivElement | null>(null)
  /* 直播播放器实例句柄：用来往画面上推实时弹幕 */
  const playerRef = useRef<LivePlayerHandle | null>(null)

  /* ================= 加载分区 ================= */
  useEffect(() => {
    void (async () => {
      try {
        const list = unwrap(await window.bili.live.areas())
        setAreas(list)
      } catch {
        /* 分区拿不到不影响看推荐 */
      }
    })()
  }, [])

  /* ================= 加载房间列表 ================= */
  const loadRooms = useCallback(
    async (opts: { page: number; areaId?: number | null; parentAreaId?: number | null }) => {
      const isFirst = opts.page === 1
      if (isFirst) setLoading(true)
      else setLoadingMore(true)
      try {
        let list: LiveRoom[]
        if (opts.areaId) {
          list = unwrap(await window.bili.live.byArea({ areaId: opts.areaId, page: opts.page, pageSize: 30 }))
        } else if (opts.parentAreaId) {
          list = unwrap(
            await window.bili.live.byArea({ parentAreaId: opts.parentAreaId, page: opts.page, pageSize: 30 })
          )
        } else {
          list = unwrap(await window.bili.live.recommend({ page: opts.page, pageSize: 30 }))
        }
        setRooms((prev) => (isFirst ? list : [...prev, ...list]))
        setHasMore(list.length >= 20)
      } catch (err) {
        if (isFirst) setRooms([])
        toast((err as Error).message, 'error')
        setHasMore(false)
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [toast]
  )

  useEffect(() => {
    setPage(1)
    void loadRooms({ page: 1, areaId: activeSub, parentAreaId: activeArea })
  }, [activeArea, activeSub, loadRooms])

  /* ================= 无限滚动 ================= */
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('main[class*="content"]')
    if (!el) return
    const onScroll = (): void => {
      if (playingRoom) return
      if (!hasMore || loadingMore || loading) return
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 400) {
        const next = page + 1
        setPage(next)
        void loadRooms({ page: next, areaId: activeSub, parentAreaId: activeArea })
      }
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [page, hasMore, loadingMore, loading, activeArea, activeSub, loadRooms, playingRoom])

  /* ================= 打开直播间 ================= */
  const openRoom = useCallback(
    async (roomId: number) => {
      setPlayingRoom(roomId)
      setParams({ room: String(roomId) }, { replace: true })
      setPlayError('')
      setPlayInfo(null)
      setRoomMeta(null)
      setMessages([])
      setStats({ online: 0, watched: 0, liked: 0 })
      setConnState('connecting')

      try {
        const info = unwrap(await window.bili.live.roomInfo(roomId))
        let anchor = { name: '', face: '', sign: '' }
        try {
          anchor = unwrap(await window.bili.live.anchor(info.uid))
        } catch {
          /* 主播信息拿不到不阻断 */
        }
        setRoomMeta({
          title: info.title,
          uname: anchor.name,
          face: anchor.face,
          cover: info.cover || info.keyframe,
          areaName: info.areaName,
          description: info.description,
          attention: info.attention,
          liveStatus: info.liveStatus,
          uid: info.uid
        })

        if (info.liveStatus !== 1) {
          setPlayError('主播未开播')
          return
        }

        const play = unwrap(await window.bili.live.play(roomId))
        setPlayInfo(play)
      } catch (err) {
        setPlayError((err as Error).message)
      }
    },
    [setParams]
  )

  /* ================= 切换画质 ================= */
  const [qualitySwitching, setQualitySwitching] = useState(false)
  const handleQualityChange = useCallback(
    async (qn: number) => {
      if (!playingRoom || qualitySwitching) return
      setQualitySwitching(true)
      try {
        const play = unwrap(await window.bili.live.play(playingRoom, qn))
        setPlayInfo(play)
      } catch (err) {
        toast((err as Error).message || '切换画质失败', 'error')
      } finally {
        setQualitySwitching(false)
      }
    },
    [playingRoom, qualitySwitching, toast]
  )

  // URL 里带 room 参数时自动打开
  useEffect(() => {
    if (roomIdFromUrl > 0) void openRoom(roomIdFromUrl)
    // 只在首次挂载时按 URL 打开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ================= 弹幕订阅 ================= */
  useEffect(() => {
    if (!playingRoom) return

    let alive = true
    setConnState('connecting')

    void (async () => {
      try {
        unwrap(await window.bili.live.danmuStart(playingRoom))
      } catch (err) {
        if (alive) setConnState('error')
        console.warn('弹幕连接失败', err)
      }
    })()

    /* 拉取官方表情映射表，交给弹幕引擎做图文混排。
     * 拿不到就保持 null，弹幕退回纯文本 —— 表情是增强，不该阻断播放。 */
    void (async () => {
      try {
        const r = await window.bili.live.emotes(playingRoom)
        if (!alive || !r.ok) return
        setEmotes(r.data)
        playerRef.current?.setEmotes(r.data)
        // 预热表情图，避免前几条弹幕先显示成文字
        preloadEmotes(Object.values(r.data))
      } catch {
        /* 忽略 */
      }
    })()

    const offMsg = window.bili.live.onDanmu(({ roomId, msg }) => {
      if (roomId !== playingRoom) return
      setMessages((prev) => {
        const next = [...prev, msg]
        return next.length > MAX_DANMAKU ? next.slice(next.length - MAX_DANMAKU) : next
      })
      /* 同时推到画面上飘过 —— 和 B 站网页版一致。
       * 只飘普通弹幕；礼物/上舰/进场这些在侧栏看就够了，
       * 全飘出来会盖住画面。 */
      if (msg.type === 'danmaku' && msg.text) {
        playerRef.current?.pushDanmaku(msg.text, colorOf(msg.color), 1)
      }
    })

    const offStats = window.bili.live.onStats(({ roomId, stats: s }) => {
      if (roomId !== playingRoom) return
      setStats((prev) => ({ ...prev, ...s }))
    })

    const offStatus = window.bili.live.onStatus(({ roomId, state }) => {
      if (roomId !== playingRoom) return
      setConnState(state)
    })

    return () => {
      alive = false
      offMsg()
      offStats()
      offStatus()
      void window.bili.live.danmuStop(playingRoom)
    }
  }, [playingRoom])

  /* 新弹幕自动滚到底 */
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [messages])

  /* ================= 返回列表 ================= */
  const backToList = (): void => {
    setPlayingRoom(0)
    setPlayInfo(null)
    setRoomMeta(null)
    setPlayError('')
    setMessages([])
    setParams({}, { replace: true })
  }

  /* ================= 分区切换 ================= */
  const handleAreaClick = (area: LiveArea): void => {
    if (activeArea === area.id && activeSub === null) {
      // 再点一次当前一级分区 → 取消筛选
      setActiveArea(null)
    } else {
      setActiveArea(area.id)
      setActiveSub(null)
    }
  }

  const currentArea = useMemo(
    () => areas.find((a) => a.id === activeArea) ?? null,
    [areas, activeArea]
  )

  /* ================= 渲染：播放中 ================= */
  if (playingRoom) {
    return (
      <div className={styles.playerPage}>
        <div className={styles.playerHeader}>
          <button className={styles.backBtn} onClick={backToList}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M15 18l-6-6 6-6" />
            </svg>
            返回直播列表
          </button>
          {roomMeta && (
            <div className={styles.headerMeta}>
              <span className={styles.liveBadge}>
                {roomMeta.liveStatus === 1 ? '● 直播中' : '未开播'}
              </span>
              <span className={styles.headerArea}>{roomMeta.areaName}</span>
            </div>
          )}
        </div>

        <div className={styles.playerBody}>
          <div className={styles.videoSide}>
            <LivePlayer
              playInfo={playInfo}
              loading={!playInfo && !playError}
              error={playError}
              danmakuEnabled={danmakuOn}
              onReady={(h) => {
                playerRef.current = h
              }}
              onRetry={() => void openRoom(playingRoom)}
              onQualityChange={(qn) => void handleQualityChange(qn)}
              qualitySwitching={qualitySwitching}
            />

            {roomMeta && (
              <div className={styles.roomInfo}>
                <div className={styles.roomTitleRow}>
                  <h1 className={styles.roomTitle}>{roomMeta.title}</h1>
                </div>
                <div className={styles.roomStats}>
                  <span>🔥 人气 {formatCount(stats.online)}</span>
                  {/* 「看过 N 人」放在这里而不是弹幕流里。
                      这个数据 B 站推得很频繁，放弹幕里会刷屏把真弹幕冲走。 */}
                  {stats.watched > 0 && <span>👀 看过 {formatCount(stats.watched)}</span>}
                  <span>👥 关注 {formatCount(roomMeta.attention)}</span>
                  {playInfo && <span>🎬 {playInfo.quality}</span>}
                  <span className={styles.connTag} data-state={connState}>
                    弹幕：{connState === 'open' ? '已连接' : connState === 'connecting' ? '连接中' : connState === 'error' ? '连接失败' : connState === 'closed' ? '已断开' : '—'}
                  </span>
                </div>
                <div className={styles.anchorRow}>
                  {roomMeta.face && (
                    <img className={styles.anchorFace} src={roomMeta.face} alt="" referrerPolicy="no-referrer" />
                  )}
                  <div className={styles.anchorInfo}>
                    <span className={styles.anchorName}>{roomMeta.uname || '未知主播'}</span>
                    {roomMeta.description && (
                      <span className={styles.anchorDesc}>{roomMeta.description}</span>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 弹幕栏 */}
          <div className={styles.danmakuSide}>
            <div className={styles.danmakuHeader}>
              <span>弹幕</span>
              <div className={styles.danmakuActions}>
                <button
                  className={`${styles.toggleBtn} ${compact ? styles.toggleOn : ''}`}
                  onClick={() => setCompact((v) => !v)}
                  title={
                    compact
                      ? '精简模式：已隐藏「进入直播间」「为主播点赞了」等高频提示'
                      : '完整模式：显示所有互动提示'
                  }
                >
                  精简
                </button>
                <button
                  className={`${styles.toggleBtn} ${danmakuOn ? styles.toggleOn : ''}`}
                  onClick={() => setDanmakuOn((v) => !v)}
                  title={danmakuOn ? '隐藏弹幕' : '显示弹幕'}
                >
                  {danmakuOn ? '显示' : '隐藏'}
                </button>
                <button
                  className={styles.toggleBtn}
                  onClick={() => setMessages([])}
                  title="清屏"
                >
                  清屏
                </button>
              </div>
            </div>

            <div className={styles.danmakuList} ref={listRef}>
              {danmakuOn &&
                messages
                  .filter((m) => !compact || (m.type !== 'enter' && m.type !== 'like'))
                  .map((m, i) => (
                  <div key={`${m.ts}-${i}`} className={styles.danmakuItem} data-type={m.type}>
                    {m.type === 'superchat' && (
                      <div className={styles.scItem}>
                        <div className={styles.scHead}>
                          {m.face && <img src={m.face} alt="" className={styles.scFace} referrerPolicy="no-referrer" />}
                          <span className={styles.scName}>{m.uname}</span>
                          <span className={styles.scPrice}>¥{m.scPrice}</span>
                        </div>
                        <div className={styles.scText}>{m.text}</div>
                      </div>
                    )}
                    {m.type === 'gift' && (
                      <div className={styles.giftItem}>
                        <span className={styles.giftUser}>{m.uname}</span>
                        <span className={styles.giftText}> 送出 {m.text}</span>
                        {m.giftPrice ? <span className={styles.giftPrice}>¥{m.giftPrice}</span> : null}
                      </div>
                    )}
                    {m.type === 'guard' && (
                      <div className={styles.guardItem}>
                        <span className={styles.guardBadge}>舰长</span>
                        <span className={styles.guardUser}>{m.uname}</span>
                        <span> {m.text}</span>
                      </div>
                    )}
                    {m.type === 'enter' && (
                      <div className={styles.enterItem}>
                        <span className={styles.enterUser}>{m.uname}</span>
                        <span className={styles.enterText}> {m.text}</span>
                      </div>
                    )}
                    {m.type === 'like' && (
                      <div className={styles.enterItem}>
                        <span className={styles.enterUser}>{m.uname}</span>
                        <span className={styles.enterText}> {m.text}</span>
                      </div>
                    )}
                    {m.type === 'notice' && (
                      <div
                        className={`${styles.noticeItem} ${styles[`notice_${m.noticeKind ?? 'other'}`] ?? ''}`}
                        onClick={
                          m.noticeRoomId
                            ? () => setPlayingRoom(m.noticeRoomId as number)
                            : undefined
                        }
                        role={m.noticeRoomId ? 'button' : undefined}
                        title={m.noticeRoomId ? '点击前往该直播间' : undefined}
                      >
                        {m.noticeKind === 'gift' && <span className={styles.noticeIcon}>🎁</span>}
                        {m.noticeKind === 'guard' && <span className={styles.noticeIcon}>⚓</span>}
                        {m.noticeKind === 'activity' && <span className={styles.noticeIcon}>📢</span>}
                        <span className={styles.noticeText}>{m.text}</span>
                      </div>
                    )}
                    {m.type === 'danmaku' && (
                      <div className={styles.chatItem}>
                        {m.medalName && (
                          <span className={styles.medal}>
                            {m.medalName}
                            {m.medalLevel}
                          </span>
                        )}
                        {m.isAdmin && <span className={styles.adminBadge}>房管</span>}
                        <span className={styles.chatName}>{m.uname}：</span>
                        <span className={styles.chatText} style={{ color: colorOf(m.color) }}>
                          <DanmakuText text={m.text} emotes={emotes} />
                        </span>
                      </div>
                    )}
                  </div>
                ))}
              {messages.length === 0 && danmakuOn && (
                <div className={styles.danmakuEmpty}>
                  {connState === 'open' ? '暂无弹幕' : '正在连接弹幕服务器…'}
                </div>
              )}
            </div>

            <div className={styles.danmakuInput}>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="发送弹幕需要登录（暂未开放）"
                disabled
                className={styles.input}
              />
            </div>
          </div>
        </div>
      </div>
    )
  }

  /* ================= 渲染：列表 ================= */
  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>直播</h1>
        <p className={styles.subtitle}>
          {activeArea ? `分区：${currentArea?.name ?? ''}` : '推荐直播'}
        </p>
      </div>

      {/* 一级分区 */}
      <div className={styles.areaBar}>
        <button
          className={`${styles.areaChip} ${activeArea === null ? styles.areaActive : ''}`}
          onClick={() => {
            setActiveArea(null)
            setActiveSub(null)
          }}
        >
          推荐
        </button>
        {areas.map((a) => (
          <button
            key={a.id}
            className={`${styles.areaChip} ${activeArea === a.id ? styles.areaActive : ''}`}
            onClick={() => handleAreaClick(a)}
          >
            {a.name}
          </button>
        ))}
      </div>

      {/* 二级分区 */}
      {currentArea && currentArea.subs.length > 0 && (
        <div className={styles.subAreaBar}>
          <button
            className={`${styles.subChip} ${activeSub === null ? styles.subActive : ''}`}
            onClick={() => setActiveSub(null)}
          >
            全部
          </button>
          {currentArea.subs.slice(0, 40).map((s) => (
            <button
              key={s.id}
              className={`${styles.subChip} ${activeSub === s.id ? styles.subActive : ''}`}
              onClick={() => setActiveSub(s.id)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <GridSkeleton count={12} />
      ) : rooms.length === 0 ? (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>📺</div>
          <p>该分区暂无直播</p>
        </div>
      ) : (
        <>
          <div className={styles.grid}>
            {rooms.map((r) => (
              <button key={r.roomId} className={styles.card} onClick={() => void openRoom(r.roomId)}>
                <div className={styles.coverWrap}>
                  <img className={styles.cover} src={r.cover} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  <span className={styles.onlineBadge}>
                    🔥 {formatCount(r.online)}
                  </span>
                  {r.areaName && <span className={styles.areaBadge}>{r.areaName}</span>}
                </div>
                <div className={styles.cardBody}>
                  <div className={styles.cardTitle} title={r.title}>
                    {r.title}
                  </div>
                  <div className={styles.cardMeta}>
                    {r.face && (
                      <img className={styles.cardFace} src={r.face} alt="" loading="lazy" referrerPolicy="no-referrer" />
                    )}
                    <span className={styles.cardUname}>{r.uname}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
          {loadingMore && (
            <div className={styles.loadMore}>
              <Spinner />
            </div>
          )}
          {!hasMore && rooms.length > 0 && (
            <div className={styles.noMore}>没有更多了</div>
          )}
        </>
      )}
    </div>
  )
}

/**
 * 弹幕文本：把「[狗头]」这类官方表情标记渲染成图片。
 *
 * 和 canvas 飘屏共用 splitDanmaku()，保证同一条弹幕在侧栏和画面上
 * 显示的表情一致。没有表情映射表时退回纯文本。
 */
function DanmakuText({ text, emotes }: { text: string; emotes: EmoteMap | null }): JSX.Element {
  if (!emotes) return <>{text}</>
  const segs = splitDanmaku(text, emotes)
  if (segs.length <= 1) return <>{text}</>
  return (
    <>
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <span key={i}>{s.value}</span>
        ) : (
          <img
            key={i}
            className={styles.chatEmote}
            src={s.url}
            alt={s.key}
            title={s.key}
            referrerPolicy="no-referrer"
          />
        )
      )}
    </>
  )
}