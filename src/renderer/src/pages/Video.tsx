/**
 * 视频播放页：播放器 + 三连 + 选集/字幕 + 评论区 + 下载
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type {
  DanmakuItem,
  PlayInfo,
  SubtitleCue,
  SubtitleTrack,
  VideoCard,
  VideoDetail,
  VideoRelation
} from '../../../shared/types'
import { Player } from '../components/Player'
import { Comments } from '../components/Comments'
import { FavPicker } from '../components/FavPicker'
import { CoinDialog } from '../components/CoinDialog'
import { ChargeDialog } from '../components/ChargeDialog'
import { NotInterestedDialog } from '../components/NotInterestedDialog'
import { ErrorState, Spinner } from '../components/ui'
import { parseVideoError } from '../lib/videoError'
import { clearRememberedLiveRoom } from '../lib/liveMemory'
import { useApp } from '../lib/context'
import {
  setPluginHost,
  setPluginVideoContext,
  setPluginDanmaku,
  setPluginTime
} from '../lib/pluginRuntime'
import {
  avatarUrl,
  buildQualities,
  formatCount,
  formatDuration,
  formatExact,
  formatRelativeTime,
  imageUrl,
  resolveQuality,
  unwrap
} from '../lib/format'
import styles from './Video.module.css'

/** 连播目标：下一集 / 下一个分P / 相关推荐第一条 */
type NextTarget = {
  cid: number
  bvid: string
  aid: number
  label: string
  kind: 'episode' | 'page' | 'related'
}
export function VideoPage(): JSX.Element {
  const { bvid = '' } = useParams<{ bvid: string }>()
  const navigate = useNavigate()
  const { settings, user, toast, updateSettings, openLogin } = useApp()
  const [searchParams] = useSearchParams()

  /* 进视频页 = 用户真的去看视频了，此时清掉直播间记忆。
   * 这样「看视频 → 回直播分区」会回到房间列表（符合预期），
   * 而「只是切到首页/热门 → 回直播分区」仍停留在原直播间。 */
  useEffect(() => {
    clearRememberedLiveRoom()
  }, [])

  /**
   * 续播起点（秒）。
   *
   * 两个来源，优先级从高到低：
   *   1. URL 的 `?t=123` —— 用户从历史页/收藏页点进来时明确要跳到那里
   *   2. 本地记录的播放进度 —— 用户直接打开某个视频时自动续上
   *
   * 第 2 条是「跨会话续播」：关掉软件再打开、甚至重装后，
   * 本地进度文件还在，点开同一个视频就能接着看。
   *
   * 为什么不在 Player 里查：Player 的 startTime 是「挂载时的初始进度，
   * 一条视频只应用一次」。如果让它自己异步查进度再跳，会和
   * 「切画质时恢复进度」的 resumeTimeRef 机制打架。在父级统一算好
   * 再传下去，语义最清晰。
   *
   * 注意：`localStartAt` 的查询放在下面 cid 声明之后（需要 cid 才能查）。
   */
  const urlStartAt = useMemo(() => {
    const raw = searchParams.get('t')
    const n = raw ? Number(raw) : 0
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }, [searchParams])

  const [detail, setDetail] = useState<VideoDetail | null>(null)
  const [playInfo, setPlayInfo] = useState<PlayInfo | null>(null)
  const [danmaku, setDanmaku] = useState<DanmakuItem[]>([])
  const [cid, setCid] = useState<number>(0)

  /** 本地记录的上次播放位置（cid 就绪后才有值） */
  const [localStartAt, setLocalStartAt] = useState(0)

  /* cid 确定后查一次本地续播进度。
   *
   * 只在「URL 没指定进度」时才查 —— 用户从历史页明确点了「从 12:34
   * 继续」时，不该被本地记录覆盖。
   *
   * 依赖里带上 bvid：同一页面内切换到另一个视频（自动连播）时，
   * cid 会变、bvid 也会变，两个都要触发重新查询。 */
  useEffect(() => {
    if (urlStartAt > 0 || !cid || !bvid) {
      setLocalStartAt(0)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const r = await window.bili.playProgress.get({ bvid, cid })
        if (!cancelled && r.ok && r.data) setLocalStartAt(r.data.position)
      } catch {
        /* 查不到就从 0 开始，不影响播放 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [bvid, cid, urlStartAt])

  /** 实际传给播放器的续播起点 */
  const startAt = urlStartAt > 0 ? urlStartAt : localStartAt

  /** 当前视频 aid（弹幕新接口需要，用 ref 让 loadPlay 能读到最新值） */
  const aidRef = useRef<number>(0)
  /** 当前视频真实 bvid（路由可能是 av 号，用 ref 保证 loadPlay 拿到正确的 BV 号） */
  const bvidRef = useRef<string>('')
  /** 当前视频详情（弹幕分段数需要 duration） */
  const detailRef = useRef<VideoDetail | null>(null)
  const [quality, setQuality] = useState<number>(settings.preferQuality)
  /** 用户是否手动选过清晰度：选过之后就不再被「设置里的默认清晰度」覆盖 */
  const userPickedRef = useRef(false)
  /** 最新设置快照：loadPlay 的依赖是 [bvid]，直接读 settings 会拿到闭包旧值 */
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [loading, setLoading] = useState(true)
  const [playLoading, setPlayLoading] = useState(false)
  /** 播放器控制栏是否已自动隐藏（用于同步隐藏返回按钮等区域的光标） */
  const [cursorHidden, setCursorHidden] = useState(false)
  const [error, setError] = useState('')
  /** 原始错误对象（用于按 code 区分提示） */
  const [errorObj, setErrorObj] = useState<unknown>(null)

  const [downloadBusy, setDownloadBusy] = useState(false)
  const [toViewBusy, setToViewBusy] = useState(false)

  // 三连
  const [relation, setRelation] = useState<VideoRelation | null>(null)
  const [tripleBusy, setTripleBusy] = useState(false)
  const [coinBusy, setCoinBusy] = useState(false)
  /* 注意：收藏走 FavPicker 弹窗（handleFav 只负责打开弹窗），
   * 真正的收藏请求在弹窗内部有 busy 态，所以这里不需要 favBusy。
   * （原代码声明了 favBusy 却从未 setFavBusy(true)，是死代码。） */

  /* 关注状态：null = 未查询（未登录/加载中），true/false = 已关注/未关注。
   * 详情页直接关注可以省掉「进入主页 → 关注 → 返回」的三步，
   * 避免丢失当前观看上下文。 */
  const [following, setFollowing] = useState<boolean | null>(null)
  const [followBusy, setFollowBusy] = useState(false)

  // 字幕
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([])
  const [needLoginSub, setNeedLoginSub] = useState(false)
  const [currentSubId, setCurrentSubId] = useState<string>('')
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([])
  const [showSubMenu, setShowSubMenu] = useState(false)

  // 选集面板
  const [showSeason, setShowSeason] = useState(false)
  // 外部跳转
  const [seekRequest, setSeekRequest] = useState<{ time: number; nonce: number }>()
  // 标签
  const [tags, setTags] = useState<{ id: number; name: string }[]>([])
  const [showNi, setShowNi] = useState(false)
  const [showFav, setShowFav] = useState(false)
  const [showCoin, setShowCoin] = useState(false)
  const [showCharge, setShowCharge] = useState(false)
  /** 用户本次会话里操作过哪些项 —— 这些项的统计数字改用精确显示，
   * 让「我自己点的这一下」立刻可见（缩写格式会四舍五入看不出变化）。 */
  const [touched, setTouched] = useState({
    like: false,
    coin: false,
    favorite: false
  })
  /** 点赞成功的按钮弹跳（内联反馈，替代全局 toast） */
  const [likePop, setLikePop] = useState(false)
  /** 弹幕加载失败提示（避免被误认为「该视频没有弹幕」） */
  const [danmakuError, setDanmakuError] = useState('')

  /* ---------- 详情 ---------- */
  const loadDetail = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const d = unwrap(await window.bili.detail(bvid))
      setDetail(d)
      setCid(d.pages[0]?.cid ?? d.cid)
      aidRef.current = d.aid
      bvidRef.current = d.bvid
      detailRef.current = d
      // 路由里是 av 号时，详情接口会返回真实 BV 号。
      // 下游 playUrl 只认 bvid，所以在这里把 URL 规范化成 BV 号，
      // 否则会出现"页面有标题但播放器没声音"（拿不到播放源）。
      if (d.bvid && d.bvid !== bvid) {
        navigate(`/video/${d.bvid}${startAt > 0 ? `?t=${startAt}` : ''}`, { replace: true })
      }
    } catch (err) {
      setError((err as Error).message)
      setErrorObj(err)
    } finally {
      setLoading(false)
    }
  }, [bvid])

  useEffect(() => {
    void loadDetail()
  }, [loadDetail])

  /* ---------- 关注状态 ----------
   * 仅登录时查询；未登录时 following 保持 null（按钮显示「+ 关注」，
   * 点击会走登录引导）。 */
  useEffect(() => {
    if (!user) {
      setFollowing(null)
      return
    }
    const mid = detail?.owner?.mid
    if (!mid) return
    let cancelled = false
    void (async () => {
      try {
        const s = unwrap(await window.bili.followState(mid))
        if (!cancelled) setFollowing(s.following)
      } catch {
        if (!cancelled) setFollowing(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [user, detail?.owner?.mid])

  /** 切换关注 */
  const toggleFollow = useCallback(async (): Promise<void> => {
    const mid = detail?.owner?.mid
    if (!mid) return
    if (!user) {
      openLogin()
      return
    }
    if (followBusy) return
    setFollowBusy(true)
    const next = !following
    try {
      unwrap(await window.bili.setFollow({ mid, follow: next }))
      setFollowing(next)
      toast(next ? '已关注' : '已取消关注', 'success')
    } catch (err) {
      toast((err as Error).message || '操作失败', 'error')
    } finally {
      setFollowBusy(false)
    }
  }, [detail?.owner?.mid, user, openLogin, followBusy, following, toast])

  /* ---------- 播放地址 + 弹幕 ---------- */
  const loadPlay = useCallback(
    async (targetCid: number, qn: number): Promise<void> => {
      if (!targetCid) return
      setPlayLoading(true)
      setError('')
      try {
        let info
        // 用 ref 里的真实 BV 号：路由可能是 av 号，直接传会拿不到播放源
        const realBvid = bvidRef.current || bvid
        try {
          info = unwrap(await window.bili.playUrl({ bvid: realBvid, cid: targetCid, quality: qn }))
        } catch (firstErr) {
          await new Promise((r) => setTimeout(r, 900))
          try {
            info = unwrap(await window.bili.playUrl({ bvid: realBvid, cid: targetCid, quality: qn }))
          } catch {
            throw firstErr
          }
        }
        setPlayInfo(info)
        /* 画质解析：同 Feed 页的问题——旧逻辑把「上次实际画质」写回 quality，
         * 再作为下次的 qn，导致播过低画质视频后高画质视频被永久降级。
         *
         * 这里区分两种调用场景：
         *   - 首次加载（用户还没手动选过画质）：按设置偏好 resolveQuality
         *   - 用户手动切清晰度（handleQualityChange 已 setQuality）：
         *     尊重用户选择，仅在该画质不存在时回退
         * 用 userPickedRef 标记，避免手动选择被设置偏好覆盖。
         */
        const picked = userPickedRef.current
        let next: number
        if (picked) {
          const hasQn = info.videos.some((v) => v.id === qn)
          next = hasQn ? qn : (info.videos[0]?.id ?? qn)
        } else {
          next = resolveQuality(settingsRef.current.preferQuality, info.videos)
        }
        setQuality(next)
      } catch (err) {
        setError((err as Error).message)
        setPlayInfo(null)
      } finally {
        setPlayLoading(false)
      }
      setDanmakuError('')
      try {
        // aid 用于弹幕新接口的 pid 参数；用 ref 读取避免闭包拿到旧值
        const list = unwrap(
          await window.bili.danmaku({
            cid: targetCid,
            aid: aidRef.current,
            // 传时长让主进程精确计算分段数，避免"空段提前终止"导致弹幕缺失
            duration: detailRef.current?.duration
          })
        )
        setDanmaku(list)
        // 同步给插件系统（自动跳伞等插件要读弹幕）
        setPluginDanmaku(list.map((d) => ({ text: d.text, time: d.time })))
        /* 弹幕到位后再通知一次插件。
         * 时序问题：onVideoChange 在 detail 加载完就触发了，那时弹幕还没拉回来，
         * 插件读 getDanmaku() 会拿到空数组从而跳过解析。
         * 这里在弹幕填充后重新触发一次，插件就能拿到完整数据。 */
        const meta = detailRef.current
        if (meta) {
          setPluginVideoContext({
            bvid: meta.bvid,
            cid: targetCid,
            title: meta.title,
            duration: meta.duration ?? 0
          })
        }
      } catch (err) {
        /* 弹幕拉取失败要让用户知道，否则会以为「这个视频没弹幕」。
         * 清空列表是对的（避免显示旧视频的弹幕），但必须给提示。 */
        setDanmaku([])
        setPluginDanmaku([])
        setDanmakuError((err as Error).message || '弹幕加载失败')
      }
    },
    [bvid]
  )

  /* 首次加载 / 换集：按当前画质加载。
   * 依赖里不放 quality，否则 handleQualityChange 自己 setQuality 会触发重复加载；
   * 画质切换由 handleQualityChange 显式调用 loadPlay。
   *
   * 换视频（bvid 变化）时清除「用户手动选过画质」标记：
   * 手动选择只对当前这个视频有效，换了视频应该回到设置里的默认清晰度，
   * 否则在一部视频上选了 360P，之后每部视频都只有 360P。
   */
  useEffect(() => {
    userPickedRef.current = false
    if (cid) void loadPlay(cid, quality)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cid])

  /* ---------- 设置里的默认清晰度变化时同步 ----------
   * 冷启动时 settings 异步加载，quality 初始可能是默认值 80；
   * 真实偏好（如 127「最高」）到达后要重新按偏好加载。
   * 但用户在本页手动选过清晰度的话，不能被设置覆盖。
   */
  useEffect(() => {
    if (userPickedRef.current) return
    if (!cid) return
    if (settings.preferQuality === quality) return
    void loadPlay(cid, settings.preferQuality)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.preferQuality])

  /* ---------- 标签 ---------- */
  useEffect(() => {
    if (!detail) return
    let cancelled = false
    void (async () => {
      try {
        const res = await window.bili.tags(detail.bvid)
        if (!cancelled && res.ok) setTags(res.data)
      } catch {
        if (!cancelled) setTags([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [detail])

  /* ---------- 三连状态 ----------
   *
   * 踩过的坑：原来这个 useCallback 依赖整个 `detail` 对象，
   * 而 detail 每次重新拉取都会变成新对象引用 → loadRelation 重建 →
   * effect 重跑。表面上没问题，但实测出现过「接口返回 like:true，
   * 页面却显示未点赞」的情况：
   *   - 首次调用发生在 cookie/登录态刚就绪的窗口期，接口返回了
   *     空的 relation（like:false）；
   *   - 后续那次正确的调用因为 detail 引用没再变化而没被触发。
   *
   * 现在改成只依赖稳定的 `aid` 数字，并在拿到「全 false」这种
   * 可疑结果时补一次重试 —— 已登录用户看自己的历史视频，
   * 三项全 false 是可能的，但概率远低于首次请求踩到未就绪状态。
   */
  const relationAid = detail?.aid ?? 0
  const loadRelation = useCallback(async (): Promise<void> => {
    if (!relationAid || !user) {
      setRelation(null)
      return
    }
    const fetchOnce = async (): Promise<{
      like: boolean
      coin: boolean
      coinCount: number
      favorite: boolean
    }> => unwrap(await window.bili.relation(relationAid))

    try {
      let rel = await fetchOnce()
      /* 全 false 时补一次：可能是首次请求赶在登录态就绪之前。
       * 延迟 600ms 给 cookie 存储一点时间。 */
      if (!rel.like && !rel.coin && !rel.favorite) {
        await new Promise((r) => setTimeout(r, 600))
        const retry = await fetchOnce()
        // 重试拿到了任意一项 true，说明第一次确实是脏数据
        if (retry.like || retry.coin || retry.favorite) rel = retry
      }
      setRelation(rel)
    } catch {
      setRelation(null)
    }
  }, [relationAid, user])

  useEffect(() => {
    void loadRelation()
  }, [loadRelation])

  /* ---------- 字幕列表 ---------- */
  useEffect(() => {
    let cancelled = false
    if (!detail || !cid) return
    void (async () => {
      try {
        const res = unwrap(await window.bili.subtitleList({ bvid: detail.bvid, cid, aid: detail.aid }))
        if (cancelled) return
        setSubtitles(res.list)
        setNeedLoginSub(res.needLogin)
      } catch {
        if (!cancelled) {
          setSubtitles([])
          setNeedLoginSub(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.aid, cid, user?.mid])

  /* 选中字幕后拉取正文 */
  useEffect(() => {
    if (!currentSubId) {
      setSubtitleCues([])
      return
    }
    const track = subtitles.find((s) => s.id === currentSubId)
    if (!track) return
    let cancelled = false
    void (async () => {
      try {
        const cues = unwrap(await window.bili.subtitleBody(track.url))
        if (!cancelled) setSubtitleCues(cues)
      } catch {
        if (!cancelled) {
          setSubtitleCues([])
          toast('字幕加载失败', 'error')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [currentSubId, subtitles, toast])

  /* ---------- 清晰度 ---------- */
  const qualities = useMemo(() => buildQualities(playInfo), [playInfo])

  const handleQualityChange = (q: number): void => {
    // 标记用户主动选择，之后不再被「设置默认清晰度」覆盖
    userPickedRef.current = true
    setQuality(q)
    void loadPlay(cid, q)
  }

  /* ---------- 画质权限提示 ----------
   * 场景：用户选了 4K / 1080P60 等大会员画质，但不是大会员。
   *
   * B 站不会报错，而是静默降级到有权限的最高画质
   * （实测：非大会员请求 qn=120，接口返回 quality=64 即 720P）。
   * 用户看到的是「选了 4K 却只有 720P」，不提示会以为软件坏了。
   *
   * 判定依据有两个，任一成立即提示：
   *   1. supportFormats 里该画质的 canWatchReason !== 0（3=需大会员）
   *   2. 请求画质 ≠ 实际画质（接口降级了）
   */
  /** 用户关闭提示后本视频内不再显示 */
  const [qualityNoticeDismissed, setQualityNoticeDismissed] = useState(false)
  /** 切换视频/画质时重置关闭状态 */
  useEffect(() => {
    setQualityNoticeDismissed(false)
  }, [bvid, cid])

  const qualityNotice = useMemo(() => {
    if (!playInfo || qualityNoticeDismissed) return null
    const req = playInfo.requestedQuality
    const act = playInfo.actualQuality
    if (!req || !act) return null

    /* 判断原则：只看「请求的画质」和「实际拿到的画质」是否一致。
     *
     * 为什么不看 needVip：
     * 实测发现 can_watch_qn_reason=3（需大会员）时，接口**仍然会返回
     * 该画质的视频流**（actualQuality 就是 4K）。既然流拿到了、能正常播，
     * 就不该弹提示打扰用户 —— 用户能看到 4K 画面，提示「需要大会员」
     * 反而让人困惑。
     *
     * needVip 的正确用途是在**画质菜单里做角标**（点击前告知），
     * 而不是播放后弹警告。这个区分很重要。
     */
    const degraded = act < req
    if (!degraded) return null

    /* 127 是「最高」这个虚拟偏好值，不是真实画质 id。
     * 请求 127 时接口返回该视频的最高可用画质（如 120），
     * 这是正常解析，不是降级 —— 必须排除，否则每个视频都误报。 */
    if (req >= 127) return null

    const reqFmt = playInfo.supportFormats?.find((f) => f.quality === req)
    const actFmt = playInfo.supportFormats?.find((f) => f.quality === act)
    const reqLabel = reqFmt?.new_description ?? `${req}`
    const actLabel = actFmt?.new_description ?? `${act}`
    const needVip = Boolean(reqFmt?.needVip)

    return {
      kind: needVip ? ('vip' as const) : ('degraded' as const),
      title: needVip ? `${reqLabel}需要大会员` : `${reqLabel}不可用`,
      desc: needVip
        ? `已自动切换到 ${actLabel}。开通大会员后可观看 ${reqLabel}。`
        : `已自动切换到 ${actLabel}。该画质可能需要登录或更高权限。`
    }
  }, [playInfo, qualityNoticeDismissed])

  /**
   * 是否需要充电才能观看。
   *
   * 判定：视频标记为充电专属，且当前用户没有为该 UP 充电过。
   * 已充电的粉丝（isUpowerPlay）可以正常观看，不提示。
   */
  const isChargeOnly = Boolean(
    detail && (detail.isUpowerExclusive || detail.isPayVideo) && !detail.isUpowerPlay
  )

  /* ---------- 三连操作 ---------- */
  const requireLogin = (): boolean => {
    if (!user) {
      openLogin()
      toast('请先登录', 'error')
      return false
    }
    return true
  }

  /* ---------- 互动数字的本地即时更新 ----------
   *
   * 踩过的坑：点赞/投币/收藏只更新了 relation（按钮高亮），
   * 但下面的「👍 点赞数 / 🪙 投币数 / ⭐ 收藏数」是直接读 detail.stat 的，
   * 于是用户自己点了赞，数字纹丝不动，看起来像没生效。
   *
   * 这里做一个本地乐观更新：操作成功后按增量改 detail.stat，
   * 让用户自己的行为立刻可见。不做轮询/实时同步 —— 那会让数字
   * 在别人点赞时乱跳，反而干扰阅读。 */
  const bumpStat = useCallback((delta: Partial<Record<'like' | 'coin' | 'favorite' | 'share', number>>): void => {
    setDetail((d) => {
      if (!d) return d
      const next = { ...d, stat: { ...d.stat } }
      for (const [k, v] of Object.entries(delta) as [keyof typeof delta, number][]) {
        const cur = next.stat[k] ?? 0
        next.stat[k] = Math.max(0, cur + v)
      }
      return next
    })
  }, [])

  const handleLike = async (): Promise<void> => {
    if (!detail || !requireLogin()) return
    const next = !(relation?.like ?? false)
    try {
      unwrap(await window.bili.like({ aid: detail.aid, like: next }))
      setRelation((r) => ({
        like: next,
        coin: r?.coin ?? false,
        coinCount: r?.coinCount ?? 0,
        favorite: r?.favorite ?? false
      }))
      // 点赞数即时 +/-1
      bumpStat({ like: next ? 1 : -1 })
      setTouched((t) => ({ ...t, like: true }))
      /* 弹一下按钮做内联反馈。
       * 只在「点赞」时弹，取消点赞不弹 —— 取消是个降温操作，
       * 再加个弹跳反而像在庆祝。 */
      if (next) {
        setLikePop(true)
        setTimeout(() => setLikePop(false), 460)
      }
      /* 不弹全局 toast。
       *
       * 按钮自身已经变成「已赞」+ 粉色高亮，统计数字也同步 +1 了，
       * 信息已经足够。再弹一条「已点赞」属于重复告知，而且会挡住
       * 内容区（用户反馈「提示太突兀」）。失败时仍然弹 toast ——
       * 那种情况用户需要明确知道操作没成功。 */
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  /** 打开投币弹窗（可选择 1 枚 / 2 枚） */
  const handleCoin = (): void => {
    if (!detail || !requireLogin()) return
    if (relation?.coin) {
      toast('已经投过币了', 'info')
      return
    }
    setShowCoin(true)
  }

  const handleFav = async (): Promise<void> => {
    if (!detail || !requireLogin()) return
    setShowFav(true)
  }

  const handleTriple = async (): Promise<void> => {
    if (!detail || !requireLogin()) return
    setTripleBusy(true)
    try {
      const res = unwrap(await window.bili.triple(detail.aid))
      const parts: string[] = []
      if (res.like) parts.push('点赞')
      if (res.coin) parts.push('投币')
      if (res.fav) parts.push('收藏')
      toast(parts.length ? `一键三连成功：${parts.join(' + ')}` : '三连未生效（可能已达上限）', parts.length ? 'success' : 'info')
      /* 三连的数字也要即时反映。用接口返回的布尔值判断实际生效了哪几项，
       * 而不是盲目 +1 —— 已经点过赞时接口不会再算一次，数字也不该动。 */
      const delta: Partial<Record<'like' | 'coin' | 'favorite', number>> = {}
      if (res.like && !relation?.like) delta.like = 1
      if (res.coin && !relation?.coin) delta.coin = 1
      if (res.fav && !relation?.favorite) delta.favorite = 1
      if (Object.keys(delta).length > 0) bumpStat(delta)
      /* 三连动到的项全部切到精确显示 */
      setTouched({
        like: true,
        coin: true,
        favorite: true
      })
      await loadRelation()
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setTripleBusy(false)
    }
  }

  /* ---------- 下载 / 稍后再看 ---------- */
  const handleDownload = async (): Promise<void> => {
    if (!detail) return
    if (!requireLogin()) return
    setDownloadBusy(true)
    try {
      unwrap(await window.bili.download.start({ bvid: detail.bvid, cid, title: detail.title, quality }))
      toast('已加入下载队列', 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setDownloadBusy(false)
    }
  }

  const handleAddToView = async (): Promise<void> => {
    if (!detail || !requireLogin()) return
    setToViewBusy(true)
    try {
      // 与右键菜单保持一致：区分「新加入」和「本来就在里面」
      const isNew = unwrap(await window.bili.toViewAdd(detail.aid))
      toast(isNew ? '已添加到稍后再看' : '该视频已在稍后再看中', isNew ? 'success' : 'info')
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setToViewBusy(false)
    }
  }

  /* ---------- 跳转到评论/字幕中的时间点 ---------- */
  const seekTo = useCallback((time: number) => {
    setSeekRequest({ time, nonce: Date.now() })
  }, [])

  /* ---------- 插件上下文同步 ----------
   * 插件（如自动跳伞）需要知道当前视频和播放进度才能工作。
   * 这里把宿主能力注册进去，插件就能调用 seekTo / toast。 */
  useEffect(() => {
    setPluginHost({
      seek: (sec: number) => setSeekRequest({ time: sec, nonce: Date.now() }),
      toast: (msg: string) => toast(msg, 'info')
    })
  }, [toast])

  /* 视频信息变化时通知插件 */
  useEffect(() => {
    if (!detail) {
      setPluginVideoContext(null)
      return
    }
    setPluginVideoContext({
      bvid: detail.bvid,
      cid,
      title: detail.title,
      duration: detail.duration ?? 0
    })
  }, [detail, cid])

  /** 不感兴趣：打开原因选择弹窗 */
  const handleNotInterested = (): void => setShowNi(true)

  /** 屏蔽标签 */
  const blockTag = (tag: string): void => {
    const list = settings.blockedKeywords ?? []
    if (list.includes(tag)) {
      toast('已屏蔽过该标签', 'info')
      return
    }
    void updateSettings({ blockedKeywords: [...list, tag] })
    toast(`已屏蔽标签：${tag}`, 'success')
  }

  /* 选集数据：分P + 合集 */
  const seasonEpisodes = detail?.season?.episodes ?? []
  const hasSelection = (detail?.pages?.length ?? 0) > 1 || seasonEpisodes.length > 0

  /* ---------- 相关推荐（播放结束后「播放下一条」用） ---------- */
  const [related, setRelated] = useState<VideoCard[]>([])
  useEffect(() => {
    if (!detail?.bvid) return
    let cancelled = false
    void (async () => {
      try {
        const list = await window.bili.related(detail.bvid)
        if (!cancelled && list.ok) setRelated(list.data)
      } catch {
        /* 推荐拿不到不影响播放 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [detail?.bvid])

  /* ---------- 自动连播 ----------
   * 分P/合集视频播完后自动切下一集，形成「追剧」闭环。
   * 普通单集视频没有下一集，但用户播完后大概率还想接着看点什么 ——
   * 所以用相关推荐的第一条兜底，弹出「播放下一条」。
   *
   * 策略：播完先给 3 秒倒计时（可取消），再自动切下一条。
   * 最后一集不自动跳转，避免循环。
   */
  const nextEpisode = useMemo(() => {
    if (!detail) return null
    // 合集优先
    if (seasonEpisodes.length > 0) {
      const idx = seasonEpisodes.findIndex((e) => e.cid === cid)
      if (idx >= 0 && idx < seasonEpisodes.length - 1) {
        const ep = seasonEpisodes[idx + 1]
        /* 必须把 bvid 一起带出来。
         *
         * 踩过的坑：合集里每一集是**独立的稿件**，各有自己的 bvid。
         * 原来这里只返回 cid，切换时也只 setCid，于是拿「当前视频的 bvid
         * + 下一集的 cid」去请求播放地址 —— B 站找不到这个组合，
         * 直接返回「啥都木有」，播放器就变成错误态。
         * 只有同一稿件内的分P才是「bvid 不变、只换 cid」。 */
        return {
          cid: ep.cid,
          bvid: ep.bvid,
          aid: ep.aid,
          label: ep.title || `第 ${idx + 2} 集`,
          kind: 'episode' as const
        }
      }
      return null
    }
    // 分P：同一稿件，bvid 不变
    const pages = detail.pages ?? []
    const pIdx = pages.findIndex((p) => p.cid === cid)
    if (pIdx >= 0 && pIdx < pages.length - 1) {
      const p = pages[pIdx + 1]
      return {
        cid: p.cid,
        bvid: detail.bvid,
        aid: detail.aid,
        label: p.part || `P${p.page}`,
        kind: 'page' as const
      }
    }
    /* 单集视频：用相关推荐第一条兜底。
     *
     * 之前这里直接 return null，于是普通视频播完只会弹一句
     * 「播放完毕」就停住了 —— 用户反馈「播放下一个的弹窗没了」。
     * 现在接上相关推荐，播完照样有倒计时和「立即播放」。
     * 只取第一条：倒计时自动跳转不应该跳到一条用户完全没预期的视频，
     * 第一条是 B 站按相关度排的，最贴近当前内容。 */
    const first = related.find((v) => v.bvid && v.bvid !== detail.bvid)
    if (first) {
      return {
        cid: first.cid,
        bvid: first.bvid,
        aid: first.aid,
        label: first.title,
        kind: 'related' as const
      }
    }
    return null
  }, [detail, cid, seasonEpisodes, related])

  /**
   * 上一集。与 `nextEpisode` 对称，但**不**用相关推荐兜底 ——
   * 「上一个」跳到一个用户没预期的视频是很怪的体验。
   */
  const prevEpisode = useMemo(() => {
    if (!detail) return null
    if (seasonEpisodes.length > 0) {
      const idx = seasonEpisodes.findIndex((e) => e.cid === cid)
      if (idx > 0) {
        const ep = seasonEpisodes[idx - 1]
        return {
          cid: ep.cid,
          bvid: ep.bvid,
          aid: ep.aid,
          label: ep.title || `第 ${idx} 集`
        }
      }
      return null
    }
    const pages = detail.pages ?? []
    const pIdx = pages.findIndex((p) => p.cid === cid)
    if (pIdx > 0) {
      const p = pages[pIdx - 1]
      return {
        cid: p.cid,
        bvid: detail.bvid,
        aid: detail.aid,
        label: p.part || `P${p.page}`
      }
    }
    return null
  }, [detail, cid, seasonEpisodes])

  /**
   * 切到某一集。合集内每一集是独立稿件（bvid 不同），
   * 分P 则是同一稿件换 cid —— 两种情况处理方式不同。
   */
  const switchEpisode = useCallback(
    (t: { cid: number; bvid: string }): void => {
      if (detail && t.bvid && t.bvid !== detail.bvid) {
        navigate(`/video/${t.bvid}`)
      } else {
        setCid(t.cid)
        /* 手动切集时清掉倒计时，避免「切了下一集又被倒计时跳一次」 */
        setAutoNextIn(null)
        pendingNextRef.current = null
      }
    },
    [detail, navigate]
  )

  /** 媒体键 / 播放器按钮：下一集 */
  const goNext = useCallback((): void => {
    const t = nextEpisode
    if (!t) {
      toast('已经是最后一集了', 'info')
      return
    }
    switchEpisode(t)
  }, [nextEpisode, switchEpisode, toast])

  /** 媒体键 / 播放器按钮：上一集 */
  const goPrev = useCallback((): void => {
    const t = prevEpisode
    if (!t) {
      toast('已经是第一集了', 'info')
      return
    }
    switchEpisode(t)
  }, [prevEpisode, switchEpisode, toast])

  /** 连播倒计时（秒）；null 表示未激活 */
  const [autoNextIn, setAutoNextIn] = useState<number | null>(null)

  /* 倒计时归零时要跳的目标。
   *
   * 为什么要单独存一份：handleEnded 里兜底拉的推荐是异步的，
   * setRelated 之后 nextEpisode 要等下一次渲染才更新，
   * 而倒计时可能在同一拍就归零 —— 那时读 nextEpisode 还是 null，
   * 于是「倒计时走完了却没跳」。这里把目标直接钉住，不依赖渲染时序。 */
  const pendingNextRef = useRef<NextTarget | null>(null)

  /** 播完时的处理：有下一集则启动倒计时 */
  const handleEnded = useCallback((): void => {
    // 设置里可以关掉自动连播
    if (settings.autoNextEpisode === false) {
      toast('播放完毕', 'info')
      return
    }

    // 已知下一集：直接钉住目标并启动倒计时
    if (nextEpisode) {
      pendingNextRef.current = nextEpisode
      setAutoNextIn(3)
      return
    }

    /* ---------- 为什么会出现「播放完毕」就停住 ----------
     *
     * nextEpisode 依赖 related（相关推荐），而 related 是异步拉的。
     * 如果视频播完时它还没回来，nextEpisode 就是 null —— 于是只弹一句
     * 「播放完毕」，没有任何后续动作。用户看到的就是「有的视频播完
     * 还是直接停住」。
     *
     * 这里补一次兜底：nextEpisode 为空时主动去拉相关推荐，
     * 拉到就启动倒计时；确实没有可用目标才提示播放完毕。
     * 这样无论推荐接口慢多久，播完都不会「卡死在那里」。 */
    void (async () => {
      try {
        const list = unwrap(await window.bili.related(bvid))
        const first = list.find((v) => v.bvid && v.bvid !== bvid)
        if (first) {
          /* 目标直接钉进 ref，不等 setRelated 的渲染时序 ——
           * 否则倒计时归零时 nextEpisode 可能还是 null，导致「倒计时走完
           * 却没跳」。 */
          pendingNextRef.current = {
            cid: first.cid,
            bvid: first.bvid,
            aid: first.aid,
            label: first.title,
            kind: 'related'
          }
          setRelated((prev) => (prev.length > 0 ? prev : list))
          setAutoNextIn(3)
          toast('播放完毕，即将播放下一条推荐', 'info')
        } else {
          toast('播放完毕', 'info')
        }
      } catch {
        // 推荐拉不到就老实提示，别让用户以为卡住了
        toast('播放完毕', 'info')
      }
    })()
  }, [nextEpisode, settings.autoNextEpisode, toast, bvid])

  /** 倒计时推进 */
  useEffect(() => {
    if (autoNextIn == null) return
    if (autoNextIn <= 0) {
      /* 优先用钉住的目标；没有则退回 nextEpisode（用户手动触发倒计时时
       * 走这条路径）。 */
      const target = pendingNextRef.current ?? nextEpisode
      setAutoNextIn(null)
      pendingNextRef.current = null
      if (target) {
        /* 跨稿件必须走路由跳转，不能只换 cid。
         *
         * 合集里每集是独立稿件，bvid/aid/cid 三者都是新的；相关推荐更是
         * 完全不同的稿件。只 setCid 会让播放器用旧 bvid + 新 cid 请求
         * 播放地址，接口返回「啥都木有」。
         * 走 navigate 会触发路由变化 → 详情重新加载 → bvidRef/aidRef 更新。
         *
         * 同一稿件的分P才只换 cid（bvid 不变）。 */
        if (target.bvid && target.bvid !== detail?.bvid) {
          navigate(`/video/${target.bvid}`)
        } else {
          setCid(target.cid)
        }
        toast(`正在播放：${target.label}`, 'info')
      }
      return
    }
    const timer = setTimeout(() => setAutoNextIn((v) => (v == null ? null : v - 1)), 1000)
    return () => clearTimeout(timer)
  }, [autoNextIn, nextEpisode, toast, navigate, detail?.bvid])

  /** 切换 cid 时取消残留的连播倒计时 */
  useEffect(() => {
    setAutoNextIn(null)
  }, [cid])

  const subLabel = useMemo(() => {
    if (!currentSubId) return '字幕'
    const t = subtitles.find((s) => s.id === currentSubId)
    return t ? t.lanDoc : '字幕'
  }, [currentSubId, subtitles])

  if (loading) {
    return (
      <div className={styles.loadingPage}>
        <Spinner size={32} />
        <span>正在加载视频信息…</span>
      </div>
    )
  }

  if (error && !detail) {
    /* 按错误码区分提示。
     *
     * 之前所有失败都走同一个 ErrorState，显示接口返回的原始 message，
     * 于是「已删除」「已下架」「审核中」「仅UP主可见」在用户看来完全
     * 一样 —— 都是「啥都木有」或「请求错误」，没法判断该等还是该放弃。 */
    const info = parseVideoError(errorObj ?? new Error(error))
    return (
      <div className={styles.loadingPage}>
        <div className={styles.videoErrorBox}>
          <div className={styles.videoErrorIcon}>{info.icon}</div>
          <h2 className={styles.videoErrorTitle}>{info.title}</h2>
          <p className={styles.videoErrorDesc}>{info.desc}</p>
          <div className={styles.videoErrorBtns}>
            {info.retryable && (
              <button className={styles.videoErrorRetry} onClick={loadDetail}>
                重试
              </button>
            )}
            <button className={styles.videoErrorBack} onClick={() => navigate(-1)}>
              返回
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!detail) return <ErrorState message="视频不存在" />

  return (
    <div className={styles.page}>
      {/* 播放器 */}
      <div className={styles.playerWrap} data-cursor-hidden={cursorHidden ? 'true' : 'false'}>
        {/* 左上角返回按钮（返回时不会刷新首页列表） */}
        <button className={styles.backOverlay} onClick={() => navigate(-1)} title="返回">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 18l-6-6 6-6" />
          </svg>
          返回
        </button>
        {playLoading && (
          <div className={styles.playLoading}>
            <Spinner size={34} />
          </div>
        )}
        {/* 自动连播倒计时浮层 */}
        {autoNextIn != null && nextEpisode && (
          <div
            className={styles.autoNextOverlay}
            /* 浮层在 Player 组件之外，鼠标移到这里不会触发 Player 的
             * onMouseMove，控制栏会保持隐藏。这里主动把光标显示出来，
             * 保证用户能看到指针并准确点击按钮。 */
            onMouseEnter={() => setCursorHidden(false)}
            onMouseMove={() => setCursorHidden(false)}
          >
            <div className={styles.autoNextCard}>
              <div className={styles.autoNextTitle}>
                {autoNextIn > 0
                  ? nextEpisode.kind === 'related'
                    ? `${autoNextIn} 秒后播放下一条推荐`
                    : `${autoNextIn} 秒后播放下一集`
                  : '正在切换…'}
              </div>
              <div className={styles.autoNextName}>{nextEpisode.label}</div>
              <div className={styles.autoNextActions}>
                <button
                  className={styles.autoNextPlay}
                  onClick={() => {
                    /* 和倒计时结束时同样的逻辑：跨稿件要走路由，
                     * 否则会用旧 bvid + 新 cid 请求，接口返回「啥都木有」。 */
                    if (nextEpisode.bvid && nextEpisode.bvid !== detail?.bvid) {
                      navigate(`/video/${nextEpisode.bvid}`)
                    } else {
                      setCid(nextEpisode.cid)
                    }
                    setAutoNextIn(null)
                  }}
                >
                  立即播放
                </button>
                <button className={styles.autoNextCancel} onClick={() => setAutoNextIn(null)}>
                  取消
                </button>
              </div>
            </div>
          </div>
        )}
        {/* ---------- 充电专属：直接把播放器区域替换成充电引导 ----------
         *
         * 踩过的坑：原来充电专属视频照样走「取播放地址 → 失败 → 显示
         * ⚠️ 无法获取播放地址」，而真正的「充电专属」提示被放在下方
         * 信息区里。用户第一眼看到的是报错，往下滚才看到原因 ——
         * 位置太靠下，而且「无法获取播放地址」这个说法完全误导，
         * 让人以为是软件坏了。
         *
         * 现在充电专属时播放器区域直接显示遮罩式引导，占满画面、
         * 居中说明原因，并把「去充电」放在最显眼的位置。 */}
        {isChargeOnly && detail ? (
          <div className={styles.chargeOverlay}>
            <div className={styles.chargeCard}>
              <div className={styles.chargeIconBig}>⚡</div>
              <h2 className={styles.chargeTitle}>充电专属视频</h2>
              <p className={styles.chargeDesc}>
                该视频仅 UP 主「{detail.owner.name}」的充电粉丝可观看
                {detail.upowerPreview ? `，可试看前 ${formatDuration(detail.upowerPreview)}` : ''}
              </p>
              <div className={styles.chargeBtns}>
                <button className={styles.chargePrimary} onClick={() => setShowCharge(true)}>
                  ⚡ 立即充电
                </button>
                <button
                  className={styles.chargeSecondary}
                  onClick={() =>
                    void window.bili.window.openExternal(
                      `https://space.bilibili.com/${detail.owner.mid}/upower`
                    )
                  }
                >
                  在浏览器打开
                </button>
              </div>
            </div>
          </div>
        ) : playInfo && playInfo.videos.length > 0 ? (
          <Player
            key={`${detail.bvid}_${cid}`}
            playInfo={playInfo}
            danmaku={danmaku}
            danmakuEnabled={settings.danmakuEnabled}
            danmakuOpacity={settings.danmakuOpacity}
            danmakuArea={settings.danmakuArea}
            danmakuFontScale={settings.danmakuFontScale}
            danmakuSpeed={settings.danmakuSpeed}
            currentQuality={quality}
            qualities={qualities}
            onQualityChange={handleQualityChange}
            poster={imageUrl(detail.cover, 960)}
            subtitleCues={subtitleCues}
            seekRequest={seekRequest}
            videoBvid={detail.bvid}
            videoCid={cid}
            videoAid={detail.aid}
            startTime={startAt}
            preferHiRes={settings.hiResAudio !== false}
            onToggleHiRes={() => void updateSettings({ hiResAudio: settings.hiResAudio === false })}
            onEnded={handleEnded}
            onProgress={(t, d) => setPluginTime(t, d)}
            onNext={nextEpisode ? goNext : undefined}
            onPrev={prevEpisode ? goPrev : undefined}
            onControlsHiddenChange={setCursorHidden}
            /* 倒计时浮层出现时强制显示控制栏与光标，
             * 否则用户看不到鼠标指针，无法准确点击「立即播放/取消」 */
            forceShowControls={autoNextIn != null}
            holdBoost
            boostRate={2}
          />
        ) : playLoading ? (
          /* 加载中显示占位，不要显示错误态。
           *
           * 原来这里只有「有 playInfo」和「没有 playInfo」两个分支，
           * 没有 playInfo 一律渲染「⚠️ 无法获取播放地址」。
           * 结果每次点开视频都会先闪一下这句报错，再切到播放器 ——
           * 用户看到的就是「点开视频会闪过一瞬间的无法加载视频地址」。 */
          <div className={styles.playerLoading}>
            <Spinner size={30} />
            <p>正在获取播放地址…</p>
          </div>
        ) : (
          <div className={styles.playError}>
            <div>⚠️</div>
            <p>{error || '无法获取播放地址'}</p>
            {!user && <p className={styles.hint}>部分视频需要登录后才能播放</p>}
            <button onClick={() => loadPlay(cid, quality)}>重试</button>
          </div>
        )}
      </div>

      {/* 信息区 */}
      <div className={styles.infoWrap}>
        <div className={styles.main}>
          <h1 className={styles.title}>{detail.title}</h1>

          {/* 充电专属提示已在播放器区域以遮罩形式展示，
           * 这里不再重复一条横幅 —— 原来横幅在标题下方，位置太靠下，
           * 用户看到的是播放器里的「无法获取播放地址」，往下滚才看到原因。 */}

          {/* 画质权限提示（选了大会员画质但无权限 / 被静默降级） */}
          {qualityNotice && (
            <div className={styles.qualityNotice}>
              <span className={styles.qualityNoticeIcon}>ℹ️</span>
              <div className={styles.qualityNoticeText}>
                <b>{qualityNotice.title}</b>
                <span>{qualityNotice.desc}</span>
              </div>
              {qualityNotice.kind === 'vip' && (
                <button
                  className={styles.qualityNoticeBtn}
                  onClick={() => void window.bili.window.openExternal('https://account.bilibili.com/big')}
                >
                  了解大会员
                </button>
              )}
              <button
                className={styles.qualityNoticeClose}
                onClick={() => setQualityNoticeDismissed(true)}
                title="不再提示"
              >
                ✕
              </button>
            </div>
          )}

          <div className={styles.metaBar}>
            <span className={styles.metaItem}>▶ {formatCount(detail.stat.view)}</span>
            <span className={styles.metaItem}>💬 {formatCount(detail.stat.danmaku)}</span>
            {/* 用户自己点过赞/投过币/收藏过的项，改用精确数字。
             * 原因：formatCount 会把 3000317 显示成「300.0万」，
             * 用户点赞后变成 3000318，四舍五入还是 300.0万 ——
             * 数字纹丝不动，用户会以为操作没生效。
             * 精确显示虽然长，但能让「我自己这一下」立即可见。 */}
            <span className={styles.metaItem}>
              👍 {touched.like ? formatExact(detail.stat.like) : formatCount(detail.stat.like)}
            </span>
            <span className={styles.metaItem}>
              🪙 {touched.coin ? formatExact(detail.stat.coin) : formatCount(detail.stat.coin)}
            </span>
            <span className={styles.metaItem}>
              ⭐{' '}
              {touched.favorite
                ? formatExact(detail.stat.favorite)
                : formatCount(detail.stat.favorite)}
            </span>
            <span className={styles.pubdate}>{formatRelativeTime(detail.pubdate)}</span>
          </div>

          {/* 三连 + 功能区 */}
          <div className={styles.actions}>
            <button
              className={`${styles.tripleBtn} ${tripleBusy ? styles.busy : ''}`}
              onClick={() => void handleTriple()}
              disabled={tripleBusy}
              title="点赞 + 投币 + 收藏"
            >
              <span className={styles.tripleIcon}>🎯</span>
              {tripleBusy ? '三连中…' : '一键三连'}
            </button>

            <button
              className={`${styles.actionBtn} ${relation?.like ? styles.actionActive : ''} ${likePop ? styles.actionPop : ''}`}
              onClick={() => void handleLike()}
            >
              👍 {relation?.like ? '已赞' : '点赞'}
            </button>
            <button
              className={`${styles.actionBtn} ${relation?.coin ? styles.actionActive : ''}`}
              onClick={() => void handleCoin()}
              disabled={coinBusy}
            >
              🪙 {relation?.coin ? `已投${relation.coinCount}币` : '投币'}
            </button>
            <button
              className={`${styles.actionBtn} ${relation?.favorite ? styles.actionActive : ''}`}
              onClick={() => void handleFav()}
            >
              ⭐ {relation?.favorite ? '已收藏' : '收藏'}
            </button>
            <button
              className={`${styles.actionBtn} ${downloadBusy ? styles.busy : ''}`}
              onClick={() => void handleDownload()}
              disabled={downloadBusy || !playInfo}
              title={!playInfo ? '等待播放地址就绪' : undefined}
            >
              ⬇ {downloadBusy ? '处理中…' : '下载'}
            </button>
            <button
              className={`${styles.actionBtn} ${toViewBusy ? styles.busy : ''}`}
              onClick={() => void handleAddToView()}
              disabled={toViewBusy}
            >
              🕐 {toViewBusy ? '处理中…' : '稍后再看'}
            </button>
            <button
              className={`${styles.actionBtn} ${settings.danmakuEnabled ? styles.actionActive : ''}`}
              onClick={() => void updateSettings({ danmakuEnabled: !settings.danmakuEnabled })}
            >
              💬 弹幕 {settings.danmakuEnabled ? '开' : '关'}
            </button>

            <button className={styles.actionBtn} onClick={handleNotInterested}>
              🚫 不感兴趣
            </button>

            {/* 字幕 */}
            <div className={styles.menuWrap}>
              <button
                className={`${styles.actionBtn} ${currentSubId ? styles.actionActive : ''}`}
                onClick={() => setShowSubMenu((v) => !v)}
              >
                💬 {subLabel}
              </button>
              {showSubMenu && (
                <div className={styles.menu}>
                  <button
                    className={`${styles.menuItem} ${!currentSubId ? styles.menuItemActive : ''}`}
                    onClick={() => {
                      setCurrentSubId('')
                      setShowSubMenu(false)
                    }}
                  >
                    关闭字幕
                  </button>
                  {subtitles.length === 0 && (
                    <div className={styles.menuEmpty}>
                      {needLoginSub ? '登录后可查看 AI 字幕' : '该视频暂无字幕'}
                    </div>
                  )}
                  {subtitles.map((s) => (
                    <button
                      key={s.id}
                      className={`${styles.menuItem} ${currentSubId === s.id ? styles.menuItemActive : ''}`}
                      onClick={() => {
                        setCurrentSubId(s.id)
                        setShowSubMenu(false)
                      }}
                    >
                      {s.lanDoc}
                      {s.isAI && <span className={styles.aiTag}>AI</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 选集 */}
            {hasSelection && (
              <button
                className={`${styles.actionBtn} ${showSeason ? styles.actionActive : ''}`}
                onClick={() => setShowSeason((v) => !v)}
              >
                📚 选集{seasonEpisodes.length > 0 ? `(${seasonEpisodes.length})` : `(${detail.pages.length})`}
              </button>
            )}
          </div>

          {/* 简介 */}
          <div className={styles.descBox}>
            <div className={styles.descHeader}>简介</div>
            <p className={`${styles.descText} selectable`}>{detail.desc || '视频没有简介'}</p>
          </div>

          {/* 标签（点击可屏蔽） */}
          {tags.length > 0 && (
            <div className={styles.tagsBox}>
              <span className={styles.tagsLabel}>标签：</span>
              {tags.map((t) => {
                const blocked = (settings.blockedKeywords ?? []).includes(t.name)
                return (
                  <button
                    key={t.id}
                    className={`${styles.tagChip} ${blocked ? styles.tagBlocked : ''}`}
                    onClick={() => blockTag(t.name)}
                    title={blocked ? '已屏蔽，点击无效果' : '点击屏蔽该标签'}
                  >
                    {t.name}
                    {blocked && ' ✕'}
                  </button>
                )
              })}
            </div>
          )}

          {/* 弹幕加载失败提示（避免被误认为「该视频没有弹幕」） */}
          {danmakuError && (
            <div className={styles.danmakuErrorBar}>
              <span>弹幕加载失败：{danmakuError}</span>
              <button className={styles.danmakuErrorRetry} onClick={() => void loadPlay(cid, quality)}>
                重试
              </button>
            </div>
          )}

          {/* 选集面板 */}
          {showSeason && hasSelection && (
            <div className={styles.pagesBox}>
              <div className={styles.descHeader}>
                {seasonEpisodes.length > 0 ? `合集 · ${detail.season?.title ?? ''}` : `分P · 共 ${detail.pages.length} 个`}
              </div>
              <div className={styles.pageList}>
                {seasonEpisodes.length > 0
                  ? seasonEpisodes.map((ep, idx) => (
                      <button
                        key={ep.id}
                        className={`${styles.pageItem} ${ep.bvid === detail.bvid && ep.cid === cid ? styles.pageItemActive : ''}`}
                        onClick={() => {
                          if (ep.bvid === detail.bvid) {
                            setCid(ep.cid)
                          } else {
                            navigate(`/video/${ep.bvid}`)
                          }
                          setShowSeason(false)
                        }}
                      >
                        <span className={styles.pageNum}>{idx + 1}</span>
                        <span className={styles.pagePart} title={ep.title}>
                          {ep.title}
                        </span>
                        <span className={styles.pageDuration}>{formatDuration(ep.duration)}</span>
                      </button>
                    ))
                  : detail.pages.map((p) => (
                      <button
                        key={p.cid}
                        className={`${styles.pageItem} ${p.cid === cid ? styles.pageItemActive : ''}`}
                        onClick={() => {
                          setCid(p.cid)
                          setShowSeason(false)
                        }}
                      >
                        <span className={styles.pageNum}>P{p.page}</span>
                        <span className={styles.pagePart} title={p.part}>
                          {p.part}
                        </span>
                        <span className={styles.pageDuration}>{formatDuration(p.duration)}</span>
                      </button>
                    ))}
              </div>
            </div>
          )}

          {/* 评论区 */}
          <Comments aid={detail.aid} upperMid={detail.owner.mid} onSeek={seekTo} />
        </div>

        {/* 右侧 UP 主 */}
        <aside className={styles.side}>
          <div className={styles.upCard}>
            <img
              className={styles.upAvatar}
              src={avatarUrl(detail.owner.face, 120)}
              alt={detail.owner.name}
              onClick={() => navigate(`/up/${detail.owner.mid}`)}
            />
            <div className={styles.upName} onClick={() => navigate(`/up/${detail.owner.mid}`)}>
              {detail.owner.name}
            </div>
            <div className={styles.upSign}>UP主</div>
            <div className={styles.upActions}>
              <button
                className={`${styles.upBtn} ${following ? styles.upBtnFollowing : styles.upBtnPrimary}`}
                onClick={() => void toggleFollow()}
                disabled={followBusy}
                title={following ? '点击取消关注' : '关注该 UP 主'}
              >
                {followBusy ? '处理中…' : following ? '已关注' : '+ 关注'}
              </button>
              <button className={styles.upBtn} onClick={() => navigate(`/up/${detail.owner.mid}`)}>
                进入主页
              </button>
            </div>
          </div>

          <div className={styles.coverCard}>
            <img src={imageUrl(detail.cover, 480)} alt="封面" loading="lazy"/>
          </div>

          <button className={styles.backBtn} onClick={() => navigate(-1)}>
            ← 返回
          </button>

          <button className={styles.feedEntryBtn} onClick={() => navigate('/feed')}>
            <span className={styles.feedEntryIcon}>⇅</span>
            <span>
              去刷视频
              <small>上下键滑动观看</small>
            </span>
          </button>
        </aside>
      </div>

      {/* 不感兴趣原因选择 */}
      {showNi && (
        <NotInterestedDialog
          video={{
            bvid: detail.bvid,
            title: detail.title,
            owner: detail.owner,
            tid: detail.tid,
            tname: detail.tname
          }}
          onClose={() => setShowNi(false)}
          onDone={() => navigate(-1)}
        />
      )}
      {/* 收藏夹选择 */}
      {/* 投币弹窗（选择投 1 枚或 2 枚） */}
      {showCoin && detail && (
        <CoinDialog
          aid={detail.aid}
          coinCount={relation?.coinCount ?? 0}
          onClose={() => setShowCoin(false)}
          onDone={() => {
            /* 投币成功：数字即时 +1（之前只 loadRelation，
             * 下面的投币数要等下次进页面才更新）。 */
            if (!relation?.coin) {
              bumpStat({ coin: 1 })
              setTouched((t) => ({ ...t, coin: true }))
            }
            void loadRelation()
          }}
        />
      )}

      {showFav && detail && (
        <FavPicker
          aid={detail.aid}
          onClose={() => setShowFav(false)}
          onDone={() => {
            /* 收藏成功：数字即时 +1（之前只改了 relation.favorite，
             * 下面的收藏数不动）。 */
            if (!relation?.favorite) {
              bumpStat({ favorite: 1 })
              setTouched((t) => ({ ...t, favorite: true }))
            }
            setRelation((r) => ({
              like: r?.like ?? false,
              coin: r?.coin ?? false,
              coinCount: r?.coinCount ?? 0,
              favorite: true
            }))
            void loadRelation()
          }}
        />
      )}

      {/* 站内充电弹窗 */}
      {showCharge && detail && (
        <ChargeDialog
          upMid={detail.owner.mid}
          upName={detail.owner.name}
          aid={detail.aid}
          onClose={() => setShowCharge(false)}
          onDone={() => {
            /* 充电成功后重新拉详情：isUpowerPlay 会变成 true，
             * 充电遮罩随之消失，播放地址也能正常获取。 */
            void loadDetail()
          }}
        />
      )}
    </div>
  )
}
