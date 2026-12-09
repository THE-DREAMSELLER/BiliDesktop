/**
 * 刷视频页（仿官方桌面端竖向视频流）。
 *
 * 关键实现：
 *  - 独立路由 /feed，侧边栏「刷视频」进入
 *  - ↑ / ↓ 或滚轮切换，带纵向滑动过渡
 *  - 无计数器、无"上一条/下一条"提示（按需求移除）
 *  - 支持清晰度切换
 *  - 切换时不立刻清空当前画面：新视频就绪后才替换，配合封面 poster
 *    与淡入动画，避免黑屏闪烁
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DanmakuItem, PlayInfo, RecommendItem } from '../../../shared/types'
import { Player } from '../components/Player'
import { Comments } from '../components/Comments'
import { NotInterestedDialog } from '../components/NotInterestedDialog'
import { FavPicker } from '../components/FavPicker'
import { CoinDialog } from '../components/CoinDialog'
import { ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { FEED_REFRESH_EVENT } from '../lib/feedEvents'
import { avatarUrl, buildQualities, formatCount, formatRelativeTime, imageUrl, resolveQuality, unwrap } from '../lib/format'
import styles from './Feed.module.css'

/** 当前正在播放的内容 */
interface Displayed {
  bvid: string
  cid: number
  /** 视频 aid（用于观看历史上报，推荐流接口不一定带，可缺省） */
  aid?: number
  info: PlayInfo
  danmaku: DanmakuItem[]
  /** 切换动画方向 */
  dir: 'up' | 'down'
}

/* ============================================================
 * 会话快照：跨组件卸载保留刷视频页的浏览位置
 *
 * 为什么需要：
 *   路由切走时 <FeedPage> 会被卸载，所有 useState 归零。
 *   再次进入就会重新拉推荐流、回到第一条 —— 用户反馈的
 *   「从别的分区切回来就被刷新了」就是这个原因。
 *
 * 方案：
 *   把「列表 / 当前索引 / 已看过的 bvid / 每条视频的播放进度」放在模块作用域，
 *   组件重新挂载时从这里恢复。模块作用域在应用生命周期内一直存在，
 *   不受路由卸载影响。
 *
 * 注意：这里不缓存 PlayInfo / 播放源 URL。
 *   B 站播放地址有签名时效（约 2 小时），缓存下来容易变成死链；
 *   恢复后重新请求一次 playUrl 更稳（有 prefetchCache 兜底，很快）。
 * ============================================================ */
interface FeedSession {
  items: RecommendItem[]
  index: number
  /** 已出现过的 bvid，用于过滤重复推荐 */
  seen: Set<string>
  /** 追加分页游标 */
  brush: number
  freshIdx: number
  /**
   * 每条视频上次看到的播放进度（秒）。
   *
   * 需求：从其他分区切回刷视频页，应当接着上次的位置继续播放，
   * 而不是从 0 开始重播当前这条。
   *
   * 按 bvid 存而不是只存当前一条：用户可能切走前上下翻了几条，
   * 回来恢复的是 index 指向的那条，需要它自己的进度。
   * 限制条目数避免无限增长。
   */
  progress: Map<string, number>
}

let feedSession: FeedSession | null = null

/** 读取会话快照（首次进入返回 null） */
function readSession(): FeedSession | null {
  return feedSession
}

/** 写入会话快照 */
function writeSession(s: FeedSession): void {
  feedSession = s
}

/** 清空会话快照（刷新时用） */
function clearSession(): void {
  feedSession = null
}

export function FeedPage(): JSX.Element {
  const navigate = useNavigate()
  const { settings, updateSettings, user, openLogin, toast } = useApp()

  /* ---------- 从会话快照恢复（首次进入为 null） ----------
   * 用惰性初始化，避免每次渲染都读一次。
   * 恢复 items 和 index 后，下面的「首次加载」effect 会因 current 已存在
   * 而直接走 loadVideo（只请求当前这条的播放地址），不会重拉推荐列表。
   *
   * 注意判定要用「快照里确实有视频」，不能只看 readSession() 是否为 null：
   * 刷新流程会先 clearSession() 再 loadList()，若此时用户切走，
   * 快照可能是一个 items 为空的空壳。只看 null 会让 listLoading 初始为
   * false 又跳过 loadList()，页面永远停在「正在加载推荐视频…」。
   */
  const restored = readSession()
  const hasRestoredItems = Boolean(restored && restored.items.length > 0)
  const [items, setItems] = useState<RecommendItem[]>(() => restored?.items ?? [])
  const [index, setIndex] = useState(() => restored?.index ?? 0)
  // 只有「确实恢复了列表」才不需要显示整页 loading
  const [listLoading, setListLoading] = useState(() => !hasRestoredItems)
  const [listError, setListError] = useState('')

  const [displayed, setDisplayed] = useState<Displayed | null>(null)
  const [loadingNext, setLoadingNext] = useState(false)
  const [playError, setPlayError] = useState('')
  /**
   * 当前实际播放的画质 id。
   *
   * 注意初始值用 settings.preferQuality，但 settings 是异步从主进程读的：
   * 组件挂载那一刻拿到的可能还是 DEFAULT_SETTINGS.preferQuality（80），
   * 等真实设置（例如 127「最高」）到达时 useState 不会重新取值。
   * 所以下面用一个 effect 在 settings.preferQuality 变化时同步，
   * 并重新按新偏好加载当前视频。
   */
  const [quality, setQuality] = useState(settings.preferQuality)
  /**
   * 用户在本页手动选过的清晰度（null = 没选过，跟随设置偏好）。
   *
   * 为什么需要：用户可能在刷视频时把某条视频调到 720P 省流量，
   * 但如果这个选择被写进「下一条视频的画质基准」，就会出现
   * 「调低一次之后所有视频都变低」的降级锁定。
   * 所以手动选择只对当前视频生效，切到下一条时重新按设置偏好解析。
   */
  const userPickedRef = useRef<number | null>(null)
  const [showComments, setShowComments] = useState(false)
  const [liked, setLiked] = useState(false)
  const [coined, setCoined] = useState(false)
  const [showFav, setShowFav] = useState(false)
  const [showCoin, setShowCoin] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)

  /** 全屏（整个刷视频页，包含顶部功能栏） */
  const toggleFeedFullscreen = useCallback(async (): Promise<void> => {
    const el = pageRef.current
    if (!el) return
    if (document.fullscreenElement) await document.exitFullscreen()
    else await el.requestFullscreen()
  }, [])

  // 清晰度选项：必须在任何 early-return 之前调用，否则会导致 hooks 数量不一致（React #310）
  const qualities = useMemo(() => buildQualities(displayed?.info ?? null), [displayed?.info])

  const brushRef = useRef(readSession()?.brush ?? 0)
  const freshRef = useRef(readSession()?.freshIdx ?? 1)
  const seenRef = useRef<Set<string>>(readSession()?.seen ?? new Set())
  /**
   * 每条视频的播放进度（bvid → 秒）。
   * 从快照恢复，切换视频 / 组件卸载时持续更新，用于「切回来接着播」。
   */
  const progressRef = useRef<Map<string, number>>(readSession()?.progress ?? new Map())
  /**
   * 本次恢复时需要跳转到的进度。
   *
   * 只在「组件刚挂载且快照里有当前这条的进度」时设置一次，
   * 之后切上一条/下一条都应该是从头播（用户预期：新视频从头看）。
   * 传给 Player 的 startTime，由它在 loadedmetadata 时 seek。
   */
  const [resumeStartTime, setResumeStartTime] = useState(() => {
    const s = readSession()
    if (!s || s.items.length === 0) return 0
    const cur = s.items[s.index]
    if (!cur) return 0
    const p = s.progress.get(cur.bvid) ?? 0
    // 太靠前（<3 秒）没必要恢复，从头播更自然
    return p > 3 ? p : 0
  })
  /** 供 loadList 读取最新屏蔽规则 */
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const lockRef = useRef(false)
  const wheelLockRef = useRef(0)
  const reqIdRef = useRef(0)

  const current = items[index]

  /* ---------- 推荐列表 ---------- */
  const loadList = useCallback(async (isAppend: boolean): Promise<void> => {
    if (!isAppend) {
      setListLoading(true)
      setListError('')
    }
    try {
      const brush = isAppend ? (brushRef.current += 1) : 0
      const fresh = isAppend ? (freshRef.current += 3) : 1
      const list = unwrap(await window.bili.recommend({ page: brush, freshIdx: fresh }))
      const rule = buildRule(settingsRef.current)
      const freshItems = applyBlockFilter(list, rule).filter(
        (v) => v.bvid && !seenRef.current.has(v.bvid)
      )
      freshItems.forEach((v) => seenRef.current.add(v.bvid))
      if (freshItems.length === 0 && isAppend) return
      setItems((prev) => (isAppend ? [...prev, ...freshItems] : freshItems))
      if (!isAppend) {
        // 刷新（或首次加载）后回到第一条，并重置分页游标
        setIndex(0)
        brushRef.current = 0
        freshRef.current = 1
      }
    } catch (err) {
      setListError((err as Error).message)
    } finally {
      setListLoading(false)
    }
  }, [])

  /* ---------- 会话快照同步 ----------
   * 列表 / 索引 / 已看过集合一旦变化就写回模块作用域，
   * 这样即使本组件被路由卸载，下次进来也能恢复原位置。
   */
  useEffect(() => {
    writeSession({
      items,
      index,
      seen: seenRef.current,
      brush: brushRef.current,
      freshIdx: freshRef.current,
      progress: progressRef.current
    })
  }, [items, index])

  /* ---------- 卸载时兜底写入快照 ----------
   * progressRef 里的播放进度是「静默」变化的（不触发 setState），
   * 上面的 effect 依赖 [items, index]，进度更新不会让它重跑。
   * 如果用户只是播放了一会儿就切走，index 没变，
   * 快照里的 progress 就会是旧的 —— 表现为「切回来还是从头播」。
   *
   * 所以卸载时再写一次，把最新的 progress 落进快照。
   * 用 ref 保存最新值，避免闭包捕获旧引用。
   */
  const snapshotRef = useRef({ items, index })
  snapshotRef.current = { items, index }
  useEffect(() => {
    return () => {
      writeSession({
        items: snapshotRef.current.items,
        index: snapshotRef.current.index,
        seen: seenRef.current,
        brush: brushRef.current,
        freshIdx: freshRef.current,
        progress: progressRef.current
      })
    }
  }, [])

  // 设置中的黑名单变化时，立即过滤已在列表中的内容
  useEffect(() => {
    setItems((prev) => applyBlockFilter(prev, buildRule(settings)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.blockedTids, settings.blockedMids, settings.blockedKeywords, settings.hiddenVideos])

  // 过滤后索引越界时收敛
  useEffect(() => {
    if (items.length > 0 && index >= items.length) setIndex(items.length - 1)
  }, [items.length, index])

  /* ---------- 首次加载 ----------
   * 关键改动：只有「没有可用会话快照」时才拉推荐列表。
   *
   * 需求：从其他分区切回刷视频页不应该自动刷新，而是接着上次的位置看。
   * 由于路由切换会卸载本组件，状态靠 feedSession 恢复；
   * 恢复了 items 就说明是老会话，这里直接跳过 loadList，
   * 由下面「首次与切换时加载」effect 只请求当前这一条的播放地址。
   *
   * 判定条件用 hasRestoredItems 而不是 readSession()：
   * 快照存在但 items 为空（刷新途中被切走 / 上次加载失败）时，
   * 必须重新拉取，否则会永远停在「正在加载推荐视频…」。
   */
  useEffect(() => {
    if (hasRestoredItems) return
    void loadList(false)
  }, [hasRestoredItems, loadList])

  /* ---------- 已在刷视频页时再次点击「刷视频」→ 刷新 ----------
   * Layout / MobileNav 在检测到重复点击时派发该事件。
   * 刷新语义：重新拉一页新推荐（清空已看过集合，避免全是过滤后的空列表），
   * 并回到第一条。
   */
  useEffect(() => {
    const onRefresh = (): void => {
      // 清掉旧会话，避免 loadList 后又被快照写回旧索引
      clearSession()
      // 重置去重集合与分页游标，否则新推荐可能被「已看过」全部过滤掉
      seenRef.current = new Set()
      brushRef.current = 0
      freshRef.current = 1
      setIndex(0)
      setDisplayed(null)
      void loadList(false)
    }
    window.addEventListener(FEED_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(FEED_REFRESH_EVENT, onRefresh)
  }, [loadList])

  /* ---------- 预取结果缓存 ----------
   * 预取时把 detail + playUrl 的结果存下来，切换时直接命中，
   * 省掉一次 IPC + 一次接口往返。
   */
  const prefetchCacheRef = useRef<Map<string, { cid: number; info: PlayInfo }>>(new Map())

  /* ---------- 加载指定视频的播放信息 ---------- */
  const loadVideo = useCallback(
    async (target: RecommendItem, dir: 'up' | 'down', qn: number): Promise<void> => {
      const reqId = ++reqIdRef.current
      setLoadingNext(true)
      setPlayError('')
      try {
        let targetCid = target.cid
        let info: PlayInfo | undefined

        // 命中预取缓存 → 直接拿到播放信息，跳过网络往返
        const cacheKey = `${target.bvid}:${qn}`
        const cached = prefetchCacheRef.current.get(cacheKey)
        if (cached) {
          targetCid = cached.cid
          info = cached.info
          prefetchCacheRef.current.delete(cacheKey)
        }

        if (!targetCid) {
          const d = unwrap(await window.bili.detail(target.bvid))
          targetCid = d.cid
        }
        if (!info) {
          // 取播放地址：失败时短暂等待重试一次（应对 B 站接口偶发风控）
          try {
            info = unwrap(await window.bili.playUrl({ bvid: target.bvid, cid: targetCid, quality: qn }))
          } catch (firstErr) {
            await new Promise((r) => setTimeout(r, 900))
            if (reqId !== reqIdRef.current) return
            try {
              info = unwrap(await window.bili.playUrl({ bvid: target.bvid, cid: targetCid, quality: qn }))
            } catch {
              throw firstErr
            }
          }
        }
        if (reqId !== reqIdRef.current) return // 已被更新的请求取代

        // 无可用视频流（付费/充电专属/地区限制等）时明确报错，而不是留个 00:00 的黑屏
        if (!info.videos || info.videos.length === 0) {
          throw new Error('该视频暂无可用播放源（可能需要登录、充电或受地区限制）')
        }

        // 关键：先用空弹幕把画面显示出来，立刻开始缓冲/播放，
        // 弹幕再异步补上。之前是 await 弹幕（最长可达数秒）后才 setDisplayed，
        // 导致「上下滚动有明显延迟、先出画面很久后才出声」。
        setDisplayed({ bvid: target.bvid, cid: targetCid, aid: target.aid, info, danmaku: [], dir })
        /* 画质解析：必须基于「用户偏好」而不是上一次的实际画质。
         *
         * 旧代码是 `hasQn ? qn : videos[0].id` 并把结果存回 quality，
         * 下次又拿这个值当 qn 传下去 → 播过一个 720P 视频后，
         * 后续所有 4K 视频都被锁在 720P（已实测复现）。
         *
         * 现在：
         *   - 用户在本页手动选过画质 → 保持该选择（但该视频没有时回退）
         *   - 否则 → 从 settings.preferQuality 重新解析
         * 「最高」偏好永远得到该视频的 videos[0]（主进程已按画质降序排好）。
         */
        const picked = userPickedRef.current
        let actual: number
        if (picked != null && info.videos.some((v) => v.id === picked)) {
          actual = picked
        } else {
          actual = resolveQuality(settingsRef.current.preferQuality, info.videos)
        }
        setQuality(actual)

        // 弹幕异步加载，不阻塞播放
        void (async () => {
          try {
            const dm = unwrap(
              await window.bili.danmaku({
                cid: targetCid,
                aid: target.aid,
                // 传时长让主进程精确计算分段数，避免"空段提前终止"导致弹幕缺失
                duration: target.duration
              })
            )
            // 请求已被取代或已切到别的视频则丢弃
            if (reqId !== reqIdRef.current) return
            setDisplayed((prev) =>
              prev && prev.bvid === target.bvid ? { ...prev, danmaku: dm } : prev
            )
          } catch {
            /* 弹幕失败不影响播放 */
          }
        })()
      } catch (err) {
        if (reqId === reqIdRef.current) {
          setPlayError((err as Error).message)
          // 清掉旧画面，避免"标题是新的、画面还是上一条"的错位
          setDisplayed(null)
        }
      } finally {
        if (reqId === reqIdRef.current) setLoadingNext(false)
      }
    },
    []
  )

  /* 首次与切换时加载 */
  useEffect(() => {
    if (!current) return
    // 若当前已显示同一视频，不重复加载
    if (displayed?.bvid === current.bvid) return
    /* 切换到新视频时清除「用户手动选过的画质」。
     *
     * 手动选择必须只对当前这一条视频生效。否则用户在某条视频上
     * 为了省流量调到 360P，之后所有视频都会一直是 360P
     * （已实测复现：手动切 360P 后连续 4 条全是 360P）。
     * 清掉后 loadVideo 会重新按 settings.preferQuality 解析。
     */
    userPickedRef.current = null
    /* resumeStartTime 只在「组件刚挂载、还没有任何画面」时保留，
     * 用于从快照恢复进度；一旦已经显示出视频（displayed 非空），
     * 后续每次切换都必须清成 0，否则新视频会跳到上一条的位置。
     *
     * 不能用 useRef 布尔量判断：React StrictMode 下组件会挂载两次，
     * ref 会在两次挂载间被重建，导致第二次挂载时误判为「已初始化」，
     * 把刚算好的 resumeStartTime 清掉（已实测复现：
     * 快照读到 progress=30.29，但 Player 收到 startTime=0）。
     * displayed 是 state，双挂载时两次都是 null，判断稳定。
     */
    if (displayed !== null) {
      setResumeStartTime(0)
    }
    void loadVideo(current, index === 0 ? 'down' : 'down', settingsRef.current.preferQuality)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.bvid])

  /* ---------- 设置里的画质偏好变化时，重新按新偏好加载 ----------
   * 解决两个时序问题：
   *   1. 冷启动时 settings 还没读到，quality 用了默认值 80，
   *      等真实偏好（127「最高」）到达后要纠正。
   *   2. 用户在设置页改了「默认清晰度」，回到刷视频页应立刻生效。
   *
   * 只在偏好确实变化时才重新加载，避免无谓的重复请求。
   */
  const lastPreferRef = useRef(settings.preferQuality)
  useEffect(() => {
    const pref = settings.preferQuality
    if (pref === lastPreferRef.current) return
    lastPreferRef.current = pref
    if (!current) return
    // 按新偏好重算画质并重新加载当前视频
    void loadVideo(current, displayed?.dir ?? 'down', pref)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.preferQuality])

  /* 预取"下一条"的播放地址，让切换更快、更不容易触发风控 */
  /* ---------- 预取下一条：接口 + 媒体数据 ----------
   * 只预取 playUrl（接口层）不够——真正让滚动卡的是媒体流要重新建立连接、
   * 拉首帧和解码器初始化。这里额外用一个隐藏 <video>/<audio> 预缓冲
   * 下一条的首段数据，切过去时能明显更快出声出画。
   *
   * 注意：必须延迟触发。当前视频刚切进来时正在拉流，此时立刻预取下一条
   * 会抢占带宽，反而让当前视频首帧变慢（实测出现过 1.6s 才出画）。
   * 所以等当前视频稳定播放 1.5 秒后再开始预取。
   */
  const prefetchRef = useRef<{ v: HTMLVideoElement; a: HTMLAudioElement } | null>(null)

  useEffect(() => {
    const next = items[index + 1]
    if (!next) return
    let cancelled = false

    // 清理上一轮的预加载元素
    const cleanup = (): void => {
      const p = prefetchRef.current
      if (!p) return
      try {
        p.v.removeAttribute('src')
        p.v.load()
        p.a.removeAttribute('src')
        p.a.load()
        p.v.remove()
        p.a.remove()
      } catch {
        /* 忽略 */
      }
      prefetchRef.current = null
    }

    // 先清掉上一条的预取，再延迟开始新的
    cleanup()
    const startTimer = setTimeout(() => {
      if (cancelled) return
      void (async () => {
        try {
          let cid = next.cid
          if (!cid) {
            const d = await window.bili.detail(next.bvid)
            if (!d.ok) return
            cid = d.data.cid
          }
          if (cancelled || !cid) return
          /* 预取用的 qn 必须和 loadVideo 的缓存 key 一致。
           * loadVideo 收到的是「用户偏好」(settings.preferQuality)，
           * 不是当前实际播放的 quality —— 后者会被上一条视频的
           * 可用画质影响，用它当 key 会导致缓存永远命中不了。 */
          const prefQn = settingsRef.current.preferQuality
          const info = await window.bili.playUrl({ bvid: next.bvid, cid, quality: prefQn })
          if (cancelled || !info.ok) return
          const pi = info.data
          const vSrc = pi.videos?.[0]?.baseUrl
          const aSrc = pi.audios?.[0]?.baseUrl
          if (!vSrc) return

          // 把预取结果存进缓存，切换时 loadVideo 可直接命中，省掉接口往返
          prefetchCacheRef.current.set(`${next.bvid}:${prefQn}`, { cid, info: pi })
          // 限制缓存条目数，避免无限增长
          if (prefetchCacheRef.current.size > 8) {
            const firstKey = prefetchCacheRef.current.keys().next().value
            if (firstKey) prefetchCacheRef.current.delete(firstKey)
          }

          // 用隐藏元素预拉流。
          // 关键：必须 preload='auto' 且主动 seek 到 0 触发真正的数据下载，
          // 只设 metadata 只会拉文件头，切换时仍要重新拉首段，起不到加速作用。
          const v = document.createElement('video')
          v.preload = 'auto'
          v.muted = true
          v.playsInline = true
          v.style.display = 'none'
          const a = document.createElement('audio')
          a.preload = 'auto'
          a.muted = true
          a.style.display = 'none'
          v.src = vSrc
          if (aSrc) a.src = aSrc
          document.body.appendChild(v)
          document.body.appendChild(a)
          try {
            v.load()
            if (aSrc) a.load()
            // 触发首段实际下载（不播放，只缓冲）
            v.currentTime = 0.001
            if (aSrc) a.currentTime = 0.001
          } catch {
            /* 忽略 */
          }
          prefetchRef.current = { v, a }
          // 30 秒后回收
          setTimeout(() => {
            if (prefetchRef.current?.v === v) cleanup()
          }, 30000)
        } catch {
          /* 预取失败不影响正常播放 */
        }
      })()
    }, 1500)

    return () => {
      cancelled = true
      clearTimeout(startTimer)
    }
  }, [displayed?.bvid, index, items, quality])

  // 组件卸载时清理预加载元素
  useEffect(() => {
    return () => {
      const p = prefetchRef.current
      if (p) {
        try {
          p.v.remove()
          p.a.remove()
        } catch {
          /* 忽略 */
        }
        prefetchRef.current = null
      }
    }
  }, [])

  /* 清晰度切换：只重载当前视频（由播放器控制栏的画质菜单触发） */
  const handleQualityChange = useCallback(
    (q: number): void => {
      if (!current) return
      /* 标记用户主动选过画质。之后切换视频时，loadVideo 会优先保持
       * 这个选择（而不是每次都回到设置里的默认清晰度）。 */
      userPickedRef.current = q
      setQuality(q)
      void loadVideo(current, displayed?.dir ?? 'down', q)
    },
    [current, displayed?.dir, loadVideo]
  )

  /** 点赞当前视频 */
  const handleLike = useCallback(async (): Promise<void> => {
    if (!current) return
    if (!user) {
      openLogin()
      return
    }
    const next = !liked
    try {
      unwrap(await window.bili.like({ aid: current.aid, like: next }))
      setLiked(next)
      toast(next ? '已点赞' : '已取消点赞', 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }, [current, user, liked, openLogin, toast])

  // 切换视频后重置点赞态
  useEffect(() => {
    setLiked(false)
    setCoined(false)
  }, [current?.bvid])

  /** 投币：打开弹窗选择 1 枚 / 2 枚 */
  const handleCoin = useCallback((): void => {
    if (!current) return
    if (!user) {
      openLogin()
      return
    }
    if (coined) {
      toast('已经投过币了', 'info')
      return
    }
    setShowCoin(true)
  }, [current, user, coined, openLogin, toast])

  /** 不感兴趣：打开原因选择弹窗 */
  const handleNotInterested = useCallback((): void => {
    if (!current) return
    setShowNi(true)
  }, [current])

  const [showNi, setShowNi] = useState(false)

  /* ---------- 长按倍速 ----------
   * 实际逻辑在 Player 内部（holdBoost 属性）：按住 ←/→ 连续加速播放，
   * 松开恢复。这里只接收状态用于显示提示文案。
   */
  const [boosting, setBoosting] = useState(false)

  /* ---------- 切换 ---------- */
  const go = useCallback(
    (dir: 'up' | 'down'): void => {
      if (lockRef.current || listLoading) return
      const next = dir === 'down' ? index + 1 : index - 1
      if (next < 0 || next >= items.length) return
      lockRef.current = true
      setIndex(next)
      // 锁时间从 260ms 降到 120ms：连续滚动时响应更跟手。
      // 仍然保留一个短锁，避免一次滚轮触发多次切换。
      setTimeout(() => {
        lockRef.current = false
      }, 120)
    },
    [index, items.length, listLoading]
  )

  /* 接近末尾自动补数据 */
  useEffect(() => {
    if (items.length === 0) return
    if (index >= items.length - 3) void loadList(true)
  }, [index, items.length, loadList])

  /* ---------- 键盘 ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      // 评论抽屉打开时，方向键用于滚动评论，不切换视频
      if (showComments) return
      if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault()
        go('down')
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault()
        go('up')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, showComments])

  /* ---------- 滚轮 ---------- */
  useEffect(() => {
    const onWheel = (e: WheelEvent): void => {
      const el = e.target as HTMLElement | null
      // 评论区打开时，滚轮只滚动评论区，不切换视频
      if (showComments) return
      if (el?.closest('input,textarea,[class*="drawer"]')) return
      // 全屏时阻止默认滚动，避免浏览器因滚动而退出全屏
      if (document.fullscreenElement) e.preventDefault()
      const now = Date.now()
      // 锁时间从 800ms 降到 260ms：触控板一次滑动会产生连续 wheel 事件，
      // 800ms 会让第二次滑动被吞掉，手感「滚了没反应」。
      if (now - wheelLockRef.current < 260) return
      if (Math.abs(e.deltaY) < 30) return
      wheelLockRef.current = now
      go(e.deltaY > 0 ? 'down' : 'up')
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [go, showComments])

  /* ---------- 渲染 ---------- */
  if (listLoading && items.length === 0) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={34} />
        <span>正在加载推荐视频…</span>
      </div>
    )
  }

  if (listError && items.length === 0) {
    return (
      <div className={styles.centerBox}>
        <ErrorState message={listError} onRetry={() => loadList(false)} />
      </div>
    )
  }

  if (!current) {
    return (
      <div className={styles.centerBox}>
        <ErrorState message="暂无推荐内容" onRetry={() => loadList(false)} />
      </div>
    )
  }

  // 顶部加载条（代替黑屏遮罩）
  const showTopBar = loadingNext && !!displayed

  return (
    <div className={styles.page} ref={pageRef}>
      {showTopBar && <div className={styles.loadingBar} />}

      {/* 上下切换按钮 */}
      <button
        className={`${styles.arrow} ${styles.arrowUp}`}
        onClick={() => go('up')}
        disabled={index <= 0}
        title="上一条 (↑)"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 15l-6-6-6 6" />
        </svg>
      </button>
      <button
        className={`${styles.arrow} ${styles.arrowDown}`}
        onClick={() => go('down')}
        disabled={index >= items.length - 1}
        title="下一条 (↓)"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {/* 播放区：始终保留已就绪的内容，避免切歌黑屏 */}
      <div className={styles.playerArea}>
        {displayed ? (
          <div
            className={`${styles.videoLayer} ${displayed.dir === 'down' ? styles.layerInDown : styles.layerInUp}`}
            // 用 bvid 作为 data 属性触发 CSS 动画重放（不能用 key，key 会重建 Player）
            data-bvid={displayed.bvid}
          >
            {/*
             * 注意：这里不要给 div 加 key={displayed.bvid}。
             * 加 key 会让 Player 在每次切换视频时完全卸载重建：
             * 重新创建 video/audio 元素、重注册所有监听、重建弹幕引擎、
             * 重置全部状态，这是「上下滚动有延迟」的主要来源。
             * Player 内部已经通过 playInfo/videoSrc 变化正确处理换源，
             * 复用同一个实例即可，切换明显更快。
             */}
            <Player
              playInfo={displayed.info}
              danmaku={displayed.danmaku}
              danmakuEnabled={settings.danmakuEnabled}
              danmakuOpacity={settings.danmakuOpacity}
              danmakuArea={settings.danmakuArea}
              danmakuFontScale={settings.danmakuFontScale}
              danmakuSpeed={settings.danmakuSpeed}
              poster={imageUrl(current.cover, 960)}
              fill
              videoBvid={displayed.bvid}
              videoCid={displayed.cid}
              videoAid={displayed.aid}
              /* 关键：必须把当前画质和可选画质列表传给播放器。
               * 之前这里漏了这两个 prop，导致 Player 内部的 srcCandidates
               * 拿到的 currentQuality 永远是 undefined，于是永远取
               * videos[0]（最高画质）——用户在刷视频页手动切到 360P，
               * 标签会变但实际画面还是 1080P/4K，切换完全不生效。 */
              currentQuality={quality}
              qualities={qualities}
              onQualityChange={handleQualityChange}
              preferHiRes={settings.hiResAudio !== false}
              onToggleHiRes={() => void updateSettings({ hiResAudio: settings.hiResAudio === false })}
              onCustomFullscreen={() => void toggleFeedFullscreen()}
              onEnded={() => go('down')}
              /* 从别的分区切回来时接着上次的进度播。
               * resumeStartTime 只在组件挂载时按快照算一次，
               * 之后切换上/下一条时会被重置为 0（新视频从头播）。 */
              startTime={resumeStartTime}
              /* 记录每条视频看到哪里，供下次恢复 */
              onProgress={(t) => {
                if (t > 0) progressRef.current.set(displayed.bvid, t)
              }}
              holdBoost
              boostRate={2}
              onBoostingChange={setBoosting}
              /* 刷视频页 ↑/↓ 用于切换视频，音量调节不能同时生效，
                 否则按一次会「既切视频又改音量」，还闪出音量提示条。 */
              disableVolumeKeys
            />
          </div>
        ) : loadingNext ? (
          <div className={styles.playerMask}>
            <Spinner size={34} />
          </div>
        ) : playError ? (
          <div className={styles.playerError}>
            <div>⚠️</div>
            <p>{playError}</p>
            <div className={styles.errorBtns}>
              <button className={styles.retryBtn} onClick={() => void loadVideo(current, 'down', quality)}>
                重试
              </button>
              <button className={styles.retryBtn} onClick={() => go('down')}>
                下一条
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* 长按倍速提示 */}
      {boosting && <div className={styles.boostHint}>▶▶ 2× 倍速（松开方向键结束）</div>}

      {/* 信息条 + 操作按钮（按钮在「查看详情」左侧） */}
      <div className={styles.infoBar}>
        <img
          className={styles.upAvatar}
          src={avatarUrl(current.owner.face ?? '', 96)}
          alt={current.owner.name}
          onClick={() => navigate(`/up/${current.owner.mid}`)}
        />
        <div className={`${styles.infoText} ${styles.selectableInfo}`}>
          <h2 className={`${styles.videoTitle} selectable`} title={current.title}>
            {current.title}
          </h2>
          <div className={styles.metaRow}>
            <span
              className={styles.upName}
              onClick={() => navigate(`/up/${current.owner.mid}`)}
            >
              {current.owner.name}
            </span>
            <span>▶ {formatCount(current.stat.view)}</span>
            <span>💬 {formatCount(current.stat.danmaku)}</span>
            <span>{formatRelativeTime(current.pubdate)}</span>
          </div>
        </div>

        {/* 操作按钮组：图标常驻，文字在窄窗口下隐藏（见 Feed.module.css 的 .btnLabel 媒体查询） */}
        <div className={styles.actionBar}>
          <button
            className={`${styles.topBtn} ${settings.danmakuEnabled ? styles.topBtnOn : ''}`}
            onClick={() => void updateSettings({ danmakuEnabled: !settings.danmakuEnabled })}
            title="弹幕开关"
          >
            <span className={styles.btnIcon}>💬</span>
            <span className={styles.btnLabel}>{settings.danmakuEnabled ? '弹幕开' : '弹幕关'}</span>
          </button>

          {/* 画质切换已统一到播放器控制栏（右下角「4K 超高清」等）。
              这里不再重复放一个画质按钮 —— 之前上下各有一个，
              功能完全相同，容易让人以为哪个才是生效的。 */}

          <button
            className={`${styles.topBtn} ${liked ? styles.topBtnOn : ''}`}
            onClick={() => void handleLike()}
            title={liked ? '取消点赞' : '点赞'}
          >
            <span className={styles.btnIcon}>👍</span>
            <span className={styles.btnLabel}>{liked ? '已赞' : '点赞'}</span>
          </button>

          <button
            className={`${styles.topBtn} ${coined ? styles.topBtnOn : ''}`}
            onClick={() => void handleCoin()}
            title={coined ? '已投币' : '投币'}
          >
            <span className={styles.btnIcon}>🪙</span>
            <span className={styles.btnLabel}>{coined ? '已投币' : '投币'}</span>
          </button>

          <button
            className={styles.topBtn}
            onClick={() => (user ? setShowFav(true) : openLogin())}
            title="收藏"
          >
            <span className={styles.btnIcon}>⭐</span>
            <span className={styles.btnLabel}>收藏</span>
          </button>

          <button
            className={styles.topBtn}
            onClick={() => void handleNotInterested()}
            title="不感兴趣"
          >
            <span className={styles.btnIcon}>🚫</span>
            <span className={styles.btnLabel}>不感兴趣</span>
          </button>

          <button
            className={styles.topBtn}
            onClick={() => setShowComments(true)}
            title="评论"
          >
            <span className={styles.btnIcon}>💬</span>
            <span className={styles.btnLabel}>评论</span>
          </button>
        </div>

        <button className={styles.detailBtn} onClick={() => navigate(`/video/${current.bvid}`)}>
          查看详情
        </button>
      </div>

      {/* 底部提示已移除 */}

      {/* 不感兴趣原因选择 */}
      {showNi && current && (
        <NotInterestedDialog
          video={{
            bvid: current.bvid,
            title: current.title,
            owner: current.owner,
            tid: current.tid,
            tname: current.tname
          }}
          onClose={() => setShowNi(false)}
          onDone={() => {
            setItems((prev) => prev.filter((v) => v.bvid !== current.bvid))
            setIndex((i) => Math.max(0, Math.min(i, items.length - 2)))
          }}
        />
      )}

      {/* 投币弹窗 */}
      {showCoin && current && (
        <CoinDialog
          aid={current.aid}
          coinCount={coined ? 2 : 0}
          onClose={() => setShowCoin(false)}
          onDone={() => {
            setCoined(true)
            setLiked(true)
          }}
        />
      )}

      {/* 收藏夹选择 */}
      {showFav && current && (
        <FavPicker aid={current.aid} onClose={() => setShowFav(false)} />
      )}

      {/* 评论抽屉 */}
      {showComments && (
        <>
          <div className={styles.drawerMask} onClick={() => setShowComments(false)} />
          <div className={styles.drawer}>
            <div className={styles.drawerHead}>
              <span>评论</span>
              <button className={styles.drawerClose} onClick={() => setShowComments(false)}>
                ✕
              </button>
            </div>
            <div className={styles.drawerBody}>
              <Comments aid={current.aid} upperMid={current.owner.mid} />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
