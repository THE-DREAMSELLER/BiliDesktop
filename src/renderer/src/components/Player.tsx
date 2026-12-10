/**
 * 视频播放器：DASH 音视频双流同步播放 + 弹幕层 + 自定义控制条
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DanmakuItem, PlayInfo, VideoShot } from '../../../shared/types'
import { useApp } from '../lib/context'
import { DanmakuEngine } from '../lib/danmaku'
import { formatDuration } from '../lib/format'
import { registerMediaTarget, unregisterMediaTarget } from '../lib/mediaControl'
import { Spinner } from './ui'
import styles from './Player.module.css'

interface Props {
  playInfo: PlayInfo
  danmaku: DanmakuItem[]
  danmakuEnabled: boolean
  danmakuOpacity: number
  /** 弹幕显示区域（屏高比例 0.25~1） */
  danmakuArea?: number
  /** 弹幕字号缩放 */
  danmakuFontScale?: number
  /** 弹幕速度倍率 */
  danmakuSpeed?: number
  /** 初始播放进度（秒） */
  startTime?: number
  /** 切换清晰度 */
  onQualityChange?: (q: number) => void
  currentQuality?: number
  qualities?: { quality: number; label: string; needVip?: boolean }[]
  /** 播放结束时回到详情页 */
  onEnded?: () => void
  /**
   * 视频首帧出现前显示的封面图。
   * 传入后能显著减少切换视频时的黑屏闪烁。
   */
  poster?: string
  /** 切换视频/清晰度时是否自动播放，默认 true */
  autoPlay?: boolean
  /** 字幕条目（按时间渲染在画面底部） */
  subtitleCues?: { from: number; to: number; content: string }[]
  /** 外部请求跳转：nonce 变化时执行 seek */
  seekRequest?: { time: number; nonce: number }
  /** 隐藏内置全屏按钮（由父级接管全屏，例如刷视频页） */
  hideFullscreen?: boolean
  /** 自定义全屏行为（传入后全屏按钮调用它，而不是原生 fullscreen） */
  onCustomFullscreen?: () => void
  /** 填满父容器高度（刷视频页用，避免 16:9 撑破布局） */
  fill?: boolean
  /** 当前视频标识（用于加载进度条缩略图） */
  videoBvid?: string
  videoCid?: number
  /** 视频 aid（用于上报观看历史；缺省时由 bvid 反查） */
  videoAid?: number
  /** 是否上报观看进度到 B 站（默认 true，让历史与官方同步） */
  reportHistory?: boolean
  /** 是否优先使用 Hi-Res 无损音轨 */
  preferHiRes?: boolean
  /** 切换 Hi-Res 音轨 */
  onToggleHiRes?: () => void
  /**
   * 长按方向键临时倍速（刷视频页用）。
   *
   * 开启后 ←/→ 不再快进 5 秒，而是按住期间以 boostRate 连续播放、
   * 松开立即恢复原速（与官方客户端行为一致）。
   */
  holdBoost?: boolean
  /** 长按时使用的倍速，默认 2 */
  boostRate?: number
  /** 倍速状态变化回调（用于外部显示提示） */
  onBoostingChange?: (boosting: boolean) => void
  /** 控制栏显隐变化回调（true=控制栏隐藏，外部可据此隐藏光标） */
  onControlsHiddenChange?: (hidden: boolean) => void
  /**
   * 强制显示控制栏与光标。
   *
   * 用于「自动连播倒计时浮层」等需要用户点击的覆盖层出现时：
   * 此时控制栏可能已自动隐藏，光标为 none，用户看不到鼠标指针
   * 也不知道自己在点什么。置 true 会立刻恢复控制栏并重置隐藏计时器。
   */
  forceShowControls?: boolean
  /** 禁用 ↑/↓ 调节音量（刷视频页用 ↑/↓ 切换视频，需由父级接管，避免双重响应） */
  disableVolumeKeys?: boolean
  /** 下一集回调（媒体键 / 播放器按钮用）。没有下一集时不要传 */
  onNext?: () => void
  /** 上一集回调 */
  onPrev?: () => void
  /**
   * 播放进度回调（秒），约每 250ms 一次。
   *
   * 刷视频页用它记录每条视频看到哪里，从别的分区切回来时能接着播。
   * 用回调而不是让父级读 DOM：父级拿不到 Player 内部的 videoRef，
   * 且 timeupdate 频率较高，父级自己轮询会多一份定时器。
   */
  onProgress?: (time: number, duration: number) => void
}

export function Player({
  playInfo,
  danmaku,
  danmakuEnabled,
  danmakuOpacity,
  danmakuArea = 0.75,
  danmakuFontScale = 1,
  danmakuSpeed = 1,
  startTime = 0,
  onQualityChange,
  currentQuality,
  qualities = [],
  onEnded,
  poster,
  autoPlay = true,
  subtitleCues = [],
  seekRequest,
  hideFullscreen = false,
  onCustomFullscreen,
  fill = false,
  videoBvid,
  videoCid,
  videoAid,
  reportHistory = true,
  preferHiRes = false,
  onToggleHiRes,
  holdBoost = false,
  boostRate = 2,
  onBoostingChange,
  onControlsHiddenChange,
  forceShowControls = false,
  disableVolumeKeys = false,
  onProgress,
  /** 下一集（供媒体键 / 播放器按钮调用）。没有下一集时传 undefined */
  onNext,
  /** 上一集 */
  onPrev
}: Props): JSX.Element {
  const { settings, toast, updateSettings } = useApp()
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<DanmakuEngine | null>(null)
  const seekedRef = useRef(false)

  const [playing, setPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [duration, setDuration] = useState(0)
  const [buffered, setBuffered] = useState(0)
  /* 音量/倍速从设置初始化（记住上次的选择）。
   *
   * 原来直接写死 0.8 / 1，而 Video 页用 key={bvid_cid} 重建 Player，
   * 换视频/换集就重置 —— 用户调好 1.5x 追剧，每集都要重调一次。 */
  const [volume, setVolume] = useState(() => {
    const v = settings.defaultVolume
    return typeof v === 'number' && v >= 0 && v <= 1 ? v : 0.8
  })
  const [muted, setMuted] = useState(() => Boolean(settings.defaultMuted))
  const [rate, setRate] = useState(() => {
    const r = settings.defaultRate
    return typeof r === 'number' && r > 0 && r <= 4 ? r : 1
  })
  const [showControls, setShowControls] = useState(true)
  const [showDanmakuInput, setShowDanmakuInput] = useState(false)
  const [danmakuText, setDanmakuText] = useState('')
  const [fullscreen, setFullscreen] = useState(false)
  const [showRateMenu, setShowRateMenu] = useState(false)
  const [showQualityMenu, setShowQualityMenu] = useState(false)
  /** 快捷键帮助面板 */
  const [showShortcuts, setShowShortcuts] = useState(false)
  /** 媒体加载/解码失败 */
  const [mediaError, setMediaError] = useState(false)
  /** 播放失败的具体原因（用于给用户可操作的提示，而不是笼统一句话） */
  const [errorDetail, setErrorDetail] = useState('')
  /** 当前使用的播放源索引（0=主源，1+=备用源） */
  const [srcIdx, setSrcIdx] = useState(0)
  /** 看门狗记录：上次播放进度与时间 */
  const lastTickRef = useRef({ time: 0, at: Date.now() })
  /** 切源后等待 canplay 再自动播放（避免 load() 打断 play() 导致暂停） */
  const pendingPlayRef = useRef(false)
  /** 源切换时间戳：用于「切源后短时间内自动恢复播放」 */
  const srcChangedAtRef = useRef(0)
  /** 切源时需要恢复的播放进度（用于切清晰度/备用源时无缝续播） */
  const resumeTimeRef = useRef(0)
  /** 观看历史上报：上次上报的时间戳与是否已做首次登记 */
  const histReportRef = useRef({ lastAt: 0, clicked: false, startTs: 0, aid: 0 })
  /* 当前视频标识的 ref 镜像。
   *
   * `onTimeUpdate` 是在 effect 里注册的，闭包捕获的是注册那一刻的
   * props。切视频后 effect 会重新跑，但如果用户看得很快（几百毫秒内
   * 就触发 timeupdate），可能读到上一个视频的 bvid，把进度记错对象。
   * 用 ref 保证永远读到最新值。 */
  const videoBvidRef = useRef('')
  const videoCidRef = useRef(0)
  /* 画中画动作的间接引用。
   *
   * `togglePip` 依赖 pipSupported/toast，定义在键盘 effect 之后；
   * 而键盘 effect 需要响应 'p' 键。用 ref 转发，避免 TDZ 和
   * 每次 togglePip 变化都重建键盘监听。 */
  const pipActionRef = useRef<(() => Promise<void>) | null>(null)
  /** 用户是否已手动暂停。手动暂停后，看门狗不得再自动恢复播放，
   *  否则会出现"点了暂停，几秒后自己又播"的 bug。 */
  const userPausedRef = useRef(false)
  /** 切画质前是否正在播放（用于恢复） */
  const resumePlayRef = useRef(false)
  /** 用户是否主动静音过。浏览器自动播放策略会擅自把 muted 置 true，
   *  只有用户主动点过静音才应该保持静音，否则每次换源都强制取消静音。 */
  const userMutedRef = useRef(false)
  /** 最新音量（换源恢复时用）。
   *
   * 初值必须和上面的 volume state 一致 —— 原来写死 0.8，
   * 于是「用户在设置里把默认音量调成 30%，换源后却被恢复成 80%」
   * 这种情况就会发生，而且 UI 滑块还停在 30%，与实际音量对不上。 */
  const volumeRef = useRef(volume)
  /** 源切换/缓冲中显示轻量加载指示 */
  const [waitingData, setWaitingData] = useState(false)
  /** 是否正在长按倍速（用于显示提示） */
  const [boosting, setBoosting] = useState(false)

  /** 候选播放源：按当前选择的清晰度挑流，找不到再退回最高可用 */
  const srcCandidates = useMemo(() => {
    const list = playInfo.videos
    if (!list.length) return [] as string[]
    /* 优先精确匹配当前清晰度；否则取第一条（已是最高可用 + avc 优先）。
     *
     * 注意：currentQuality 可能是 127（「最高」偏好），而 videos 里
     * 真实 id 只有 120/116/112/80... 永远匹配不到，必须退回 list[0]。
     * 这里还额外做一层兜底：如果精确匹配不到，选「≤ currentQuality 的
     * 最高可用」而不是直接 list[0]，避免用户选 480P 却播成 4K。
     */
    let v = currentQuality != null ? list.find((x) => x.id === currentQuality) : undefined
    if (!v && currentQuality != null && currentQuality < 127) {
      // 该视频没有用户要的清晰度：取不超过它的最高可用
      v = list.find((x) => x.id <= currentQuality) ?? undefined
    }
    const pick = v ?? list[0]
    return [pick.baseUrl, ...(pick.backupUrl ?? [])].filter(Boolean) as string[]
  }, [playInfo, currentQuality])

  /**
   * 上报观看进度到 B 站，让「观看历史」与官方客户端同步。
   *
   * 节流策略（与网页端一致）：
   *  - 首次播放：先 click 登记，让视频出现在历史列表
   *  - 播放中：每 15 秒上报一次 heartbeat
   *  - 暂停/卸载：立即补报一次，保证退出前的进度不丢
   *
   * 上报失败静默忽略——历史同步是附加功能，不能影响播放。
   */
  const reportProgress = useCallback(
    (force = false): void => {
      if (!reportHistory) return
      const cid = videoCid
      if (!cid) return
      const v = videoRef.current
      if (!v) return
      const played = Math.floor(v.currentTime)
      // 进度太小（<3s）或已到末尾（视为看完，也报一次）之外的普通场景才节流
      const now = Date.now()
      const st = histReportRef.current
      if (!force && now - st.lastAt < 15000) return
      if (played < 3 && !st.clicked) return

      st.lastAt = now
      if (!st.startTs) st.startTs = Math.floor(now / 1000)

      // aid：优先用传入值，否则用 bvid 反查（只查一次并缓存）
      const doReport = (aid: number): void => {
        void window.bili
          .historyReport({
            aid,
            cid,
            bvid: videoBvid,
            playedTime: played,
            startTs: st.startTs,
            first: !st.clicked
          })
          .then((r) => {
            if (r.ok) st.clicked = true
          })
          .catch(() => {
            /* 静默忽略 */
          })
      }

      if (videoAid) {
        doReport(videoAid)
        return
      }
      if (st.aid) {
        doReport(st.aid)
        return
      }
      // 用 bvid 反查 aid 后缓存
      if (videoBvid) {
        void window.bili
          .detail(videoBvid)
          .then((r) => {
            if (!r.ok) return
            const aid = r.data?.aid
            if (aid) {
              st.aid = aid
              doReport(aid)
            }
          })
          .catch(() => {
            /* 静默忽略 */
          })
      }
    },
    [reportHistory, videoCid, videoBvid, videoAid]
  )

  // 定时上报（播放中每 15 秒一次）
  useEffect(() => {
    if (!reportHistory || !videoCid) return
    const timer = setInterval(() => {
      const v = videoRef.current
      if (v && !v.paused && !v.ended) reportProgress()
    }, 15000)
    return () => {
      clearInterval(timer)
      // 组件卸载时补报一次，保证退出前进度已写回
      reportProgress(true)
    }
  }, [reportHistory, videoCid, reportProgress])

  /* ---------- 换源前保存进度（关键：必须在渲染阶段同步执行）----------
   * 换清晰度 / 换视频都会改变 <video src>，浏览器随即 emptied，
   * currentTime 归零。必须在 DOM 更新前把进度存下来。
   *
   * 为什么不能只监听 playInfo：
   *   刷视频页切画质时，父组件先 setQuality(q) 再异步 loadVideo()。
   *   currentQuality 立刻变化 → srcCandidates 立刻变化 → <video src> 立刻变，
   *   而 playInfo 要等接口返回后才变。所以「第一次换源」发生在
   *   currentQuality 变化时，此时 playInfo 还是旧的 —— 只比较 playInfo
   *   会漏掉这一次，等 playInfo 到达时 currentTime 早已是 0。
   *
   * 必须区分两种换源，否则会把上一条视频的进度带到下一条：
   *   1. 同一条视频换清晰度 → 要保留进度（用户预期：接着看）
   *   2. 切到另一条视频     → 必须清零（用户预期：新视频从头播）
   *
   * 判定依据 videoBvid（父级传入的当前视频 id）：
   *   - bvid 不变 → 换画质，保存进度
   *   - bvid 变了 → 换视频，清空 resumeTimeRef，让新视频从头播
   *
   * 实测踩过的坑：只判断 currentTime>0.5 就保存，切下一条时
   * 把上一条 55 秒的进度套到了新视频上（新视频直接从 55 秒开始）。
   */
  const prevPlayInfoRef = useRef<PlayInfo | null>(null)
  const prevQualityRef = useRef<number | undefined>(currentQuality)
  const prevBvidRef = useRef<string | undefined>(videoBvid)
  const srcKeyChanged =
    prevPlayInfoRef.current !== playInfo || prevQualityRef.current !== currentQuality
  if (srcKeyChanged) {
    const v = videoRef.current
    const isFirstMount = prevPlayInfoRef.current === null
    const bvidChanged = prevBvidRef.current !== videoBvid
    if (bvidChanged) {
      /* 换视频：丢弃上一条的进度，新视频从头播。
       *
       * 只清 resumeTimeRef，不重置 seekedRef：
       * startTime 是「组件挂载时的初始进度」，一条视频只应用一次。
       * 若在这里重置 seekedRef，而 startTime 此刻还是上一条的恢复值
       * （父级 setResumeStartTime(0) 要等下一轮渲染才生效），
       * 新视频就会被 seek 到上一条的位置 —— 正是要避免的 bug。
       */
      resumeTimeRef.current = 0
      /* 观看历史上报状态必须一起重置。
       *
       * 刷视频页（Feed）刻意不给 Player 加 key 以复用实例，所以整条
       * 浏览过程都是同一个 Player。若 histReportRef 不重置：
       *   1. clicked 在第一条视频后就永久为 true → 之后每条都不再发
       *      first:true 的 click 登记 → 第 2 条起不会出现在 B 站观看历史
       *   2. aid 缓存会沿用上一条视频的 aid → 给错误的视频写心跳
       *   3. startTs 也一直是第一条的时间戳，观看时长起点错误
       */
      histReportRef.current = { lastAt: 0, clicked: false, startTs: 0, aid: 0 }
    } else if (!isFirstMount && v && v.currentTime > 0.5 && !v.ended) {
      // 同一条视频换清晰度：保留当前进度
      resumeTimeRef.current = v.currentTime
      resumePlayRef.current = !v.paused
    }
    prevPlayInfoRef.current = playInfo
    prevQualityRef.current = currentQuality
    prevBvidRef.current = videoBvid
  }

  // 切换视频/清晰度后重置到主源。
  useEffect(() => {
    setSrcIdx(0)
    setAudioIdx(0)
    setMediaError(false)
  }, [playInfo])

  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const videoSrc = srcCandidates[srcIdx] ?? ''
  // 音频源：开启 Hi-Res 且视频提供 FLAC 时优先用无损音轨
  const useHiRes = Boolean(preferHiRes && playInfo.hiRes?.baseUrl)
  /**
   * 音频候选源：主源 + 备用源。
   *
   * B 站音频流同样带 backup_url（多个 CDN 节点）。之前只用了主源，
   * 一旦该 CDN 节点异常，音频直接没声音，而视频因为有备用源回退仍能播放，
   * 表现为「只有画面没声音」「切到某个清晰度就没声音」。
   */
  const audioCandidates = useMemo(() => {
    if (useHiRes) {
      const h = playInfo.hiRes
      return h ? [h.baseUrl, ...(h.backupUrl ?? [])].filter(Boolean) : []
    }
    const a = playInfo.audios[0]
    if (!a) return []
    return [a.baseUrl, ...(a.backupUrl ?? [])].filter(Boolean)
  }, [playInfo, useHiRes])
  const [audioIdx, setAudioIdx] = useState(0)
  /** 镜像 audioIdx，供事件回调里读取最新值（避免闭包过期） */
  const audioIdxRef = useRef(0)
  useEffect(() => {
    audioIdxRef.current = audioIdx
  }, [audioIdx])
  /** 音频健康检测：上次恢复时间，避免频繁重载 */
  const lastAudioRecoverRef = useRef(0)
  /** 音频健康检测：上次观测到的 currentTime */
  const lastAudioTimeRef = useRef(0)
  /** 音频健康检测：连续不推进次数 */
  const stuckAudioCountRef = useRef(0)
  /** seek 冷静期截止时间戳：此时间之前不做音视频偏差校正，
      避免 seek 过程中反复给 audio.currentTime 赋值导致重复出声 */
  const seekingUntilRef = useRef(0)
  /** 启动后「音频在播但视频没起来」的检测定时器 */
  const startupCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 上一个 videoSrc effect 处理过的 bvid，用于区分「换画质」和「换视频」 */
  const lastVideoBvidRef = useRef<string | undefined>(videoBvid)
  /**
   * 换源代次。
   *
   * 每次 videoSrc 变化 +1。延迟回调（错误复查、seek 校验等）在执行前
   * 比较代次，不一致就放弃 —— 避免「上一条视频的定时器操作新视频」。
   * 典型症状：快速上下切换时，新视频直接跳到上一条的 55 秒。
   */
  const srcGenRef = useRef(0)
  const audioSrc = audioCandidates[audioIdx] ?? audioCandidates[0] ?? ''

  /* ---------- 音频源变化时重新加载 ----------
   * 切换清晰度 / 开关 Hi-Res 会拿到新的音频 URL。
   * <audio> 只改 src 属性不会自动重新加载，表现为"切清晰度后没声音"。
   * 这里显式 load()，并保留当前进度，等 canplay 后再同步播放。
   */
  useEffect(() => {
    const a = audioRef.current
    if (!a || !audioSrc) return
    const keepTime = videoRef.current?.currentTime ?? 0
    try {
      a.load()
    } catch {
      /* 忽略 */
    }
    // 恢复进度（load 会把 currentTime 重置为 0）
    const restore = (): void => {
      if (keepTime > 0 && Math.abs(a.currentTime - keepTime) > 0.5) {
        try {
          a.currentTime = keepTime
        } catch {
          /* 元数据未就绪时忽略，后面 syncAudio 会校正 */
        }
      }
      // 视频在播放则音频也要播放。
      // 在 loadedmetadata 就尝试 play()，不等 canplay——音频解码器启动
      // 通常要 100~300ms，早一点发起能明显缩短「先画面后声音」的间隔。
      const v = videoRef.current
      if (v && !v.paused) {
        a.playbackRate = v.playbackRate
        void a.play().catch(() => {})
      }
    }
    /**
     * 音频比视频晚就绪时（常见于换源/切清晰度），视频已经在播了，
     * 音频才刚能解码，于是出现「先有画面、过一会儿才有声音」。
     * 这里在音频可以播放的第一时间对齐时间并立即跟上，
     * 不等 2 秒一次的 syncAudio 定时器。
     */
    const onAudioReady = (): void => {
      const v = videoRef.current
      if (!v) return
      /* seek 后音频会重新触发 canplay。此时 audio.currentTime 已被
         seekToRatio 设为目标位置，这里再按「偏差 > 0.15s」对齐一次，
         等于又 seek 一遍音频 → 快进时听到重复一声。
         冷静期内只同步倍速/音量，不动时间。

         实测（拖到 50%）：onSeeking 之后 onAudioReady 又赋了一次 313.78，
         这是本可避免的第二次 seek。把容差从 0.15s 放宽到 0.5s，
         并在视频尚未 seek 完成时不干预，可消除这次多余赋值。 */
      const inCooldown = Date.now() < seekingUntilRef.current
      if (!inCooldown && !v.seeking && v.readyState >= 2) {
        // 对齐时间（容差内不打断，避免爆音）
        if (Math.abs(a.currentTime - v.currentTime) > 0.5) {
          try {
            a.currentTime = v.currentTime
          } catch {
            /* 忽略 */
          }
        }
      }
      a.playbackRate = v.playbackRate
      a.volume = v.volume
      a.muted = v.muted
      /* 音频就绪就跟着播。
       * 注意 play() 失败不能静默吞掉：audio 元素在 canplay 时刻可能
       * 仍被上一次 load() 的 AbortError 影响，这里重试一次确保出声。 */
      if (!v.paused && a.paused) {
        const p = a.play()
        if (p && typeof p.catch === 'function') {
          p.catch((e: Error) => {
            console.warn('[audio] canplay 后 play 失败，重试', e?.name)
            setTimeout(() => {
              const vv = videoRef.current
              const aa = audioRef.current
              if (vv && aa && !vv.paused && aa.paused) void aa.play().catch(() => {})
            }, 250)
          })
        }
      }
    }
    /**
     * 音频加载失败时自动切换到备用源。
     *
     * B 站音频流有多个 CDN 节点（backup_url）。主节点异常时会直接没声音，
     * 而视频有备用源能继续播，表现为「只有画面没声音」「某个清晰度没声音」。
     *
     * 实测 audio.error.code === 4（MEDIA_ELEMENT_ERROR: Format error）时，
     * 往往是当前 CDN 节点返回了错误内容（不是编码不支持——mp4a/flac
     * Chromium 都支持）。此时换节点通常就好了。
     *
     * 所有节点都失败时不再静默放弃：重置回主源并强制 reload 一次，
     * 因为 URL 可能只是短暂失效（B 站音频地址有时效）。
     */
    let audioRetryAll = 0
    const onError = (): void => {
      const code = a.error?.code
      const errMsg = a.error?.message ?? ''
      console.warn('[audio] error', code, errMsg, 'idx=', audioIdxRef.current)
      setAudioIdx((i) => {
        const next = i + 1
        if (next < audioCandidates.length) return next
        // 所有备用源都用尽了
        if (audioRetryAll < 2) {
          audioRetryAll++
          // 回到主源并重新加载，给 CDN 一个自愈机会
          setTimeout(() => {
            const el = audioRef.current
            if (!el) return
            try {
              el.load()
              const v = videoRef.current
              if (v && !v.paused) void el.play().catch(() => {})
            } catch {
              /* 忽略 */
            }
          }, 400 * audioRetryAll)
        }
        return 0
      })
    }
    a.addEventListener('loadedmetadata', restore, { once: true })
    // canplay 比 loadedmetadata 晚，此时音频真正可以出声，
    // 用它保证「视频一出声，音频立刻跟上」
    a.addEventListener('canplay', onAudioReady)
    a.addEventListener('error', onError)
    return () => {
      a.removeEventListener('loadedmetadata', restore)
      a.removeEventListener('canplay', onAudioReady)
      a.removeEventListener('error', onError)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioSrc, audioCandidates.length])

  // 播放源变化（如切换清晰度）后重新加载；播放动作交给 canplay 事件，
  // 否则 load() 会打断刚发起的 play()，表现为"播一下就停"。
  useEffect(() => {
    const v = videoRef.current
    if (!v || !videoSrc) return
    // 换源代次 +1：所有延迟回调都要校验，避免旧回调操作新视频
    srcGenRef.current += 1
    lastTickRef.current = { time: 0, at: Date.now() }
    pendingPlayRef.current = autoPlay
    srcChangedAtRef.current = Date.now()
    /* 兜底：若渲染阶段没能保存（例如非 playInfo 触发的换源，如切备用 CDN），
     * 这里补记一次。
     *
     * 只在「同一条视频」内兜底。换视频时渲染阶段已把 resumeTimeRef 清 0，
     * 此时 v.currentTime 可能仍是上一条的旧值，若在这里捕获就会把
     * 上一条的进度带到新视频（实测：新视频直接从 55 秒开始）。
     * 用 lastVideoBvidRef 判断是不是同一条视频。
     */
    if (
      lastVideoBvidRef.current === videoBvid &&
      resumeTimeRef.current <= 0 &&
      v.currentTime > 1 &&
      !v.ended
    ) {
      resumeTimeRef.current = v.currentTime
    }
    lastVideoBvidRef.current = videoBvid
    setWaitingData(true)
    try {
      v.load()
    } catch {
      /* 忽略 */
    }
    /* 应用当前倍速。
     *
     * 这是「界面显示 1.5x 但实际按 1x 播放」的修复点：
     * rate 这个 state 之前只从设置里初始化，却从没写到 media 元素上 ——
     * 只有用户手动点倍速菜单（changeRate）才会真正设置 playbackRate。
     * 于是记住的倍速只体现在 UI 上，视频实际是 1x。
     *
     * 必须放在 v.load() 之后：load() 会重置媒体状态，
     * 在它之前设置可能被丢弃。audio 元素同理（双流架构要一起设）。
     */
    if (rate !== 1) {
      try {
        v.playbackRate = rate
      } catch {
        /* 忽略 */
      }
      const ae = audioRef.current
      if (ae) {
        try {
          ae.playbackRate = rate
        } catch {
          /* 忽略 */
        }
      }
    }
    // Chromium 的自动播放策略会在无用户手势时把 autoPlay 的元素静音播放
    // （video.muted 被浏览器置为 true）。虽然主进程设置了
    // --autoplay-policy=no-user-gesture-required，但在部分环境（如 dev）
    // 仍会被置为静音，而 onVolumeChange 会把静音同步给 <audio>，
    // 最终表现为"切换清晰度后没声音"。
    // 这里在每次换源后主动恢复：只要用户没有主动静音过，就取消静音。
    if (!userMutedRef.current) {
      v.muted = false
      if (v.volume === 0) v.volume = volumeRef.current || 0.8
    }
    const a = audioRef.current
    if (a) {
      a.muted = v.muted
      a.volume = v.volume
    }
    // 兜底：1.5 秒后若仍未播放且数据已就绪，再尝试一次
    const retry = setTimeout(() => {
      const el = videoRef.current
      if (!el || !pendingPlayRef.current) return
      if (el.paused && el.readyState >= 2) {
        pendingPlayRef.current = false
        void el.play().catch(() => {})
      }
    }, 1500)
    return () => clearTimeout(retry)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoSrc, autoPlay])

  /**
   * 倍速状态 → media 元素的同步。
   *
   * 为什么单独一个 effect 而不是并进上面的 videoSrc effect：
   * videoSrc effect 里有 v.load()，把 rate 加进它的依赖会导致
   * 「改个倍速就重新加载整个视频」。这里只写 playbackRate，不碰加载流程。
   *
   * 覆盖两个场景：
   *   1. 组件挂载时把记住的倍速应用到新视频（本次 bug 的根因）
   *   2. 运行中倍速变化时（键盘 ↑↓、菜单选择）立即生效
   */
  useEffect(() => {
    const v = videoRef.current
    if (v && Math.abs((v.playbackRate || 1) - rate) > 0.001) {
      try {
        v.playbackRate = rate
      } catch {
        /* 忽略 */
      }
    }
    const a = audioRef.current
    if (a && Math.abs((a.playbackRate || 1) - rate) > 0.001) {
      try {
        a.playbackRate = rate
      } catch {
        /* 忽略 */
      }
    }
  }, [rate, videoSrc])

  /* ---------- 初始化弹幕引擎 ---------- */
  useEffect(() => {
    const engine = new DanmakuEngine()
    engine.opacity = danmakuOpacity
    engineRef.current = engine
    return () => {
      engine.stop()
      engineRef.current = null
    }
    // 仅在挂载时创建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* ---------- 绑定画布 ----------
   * 注意依赖数组必须包含 danmakuEnabled。
   * <canvas> 只在 danmakuEnabled 为 true 时才渲染，若弹幕初始是关闭的，
   * 挂载时 canvasRef.current 为 null，而依赖 [] 的 effect 只跑一次，
   * 之后打开弹幕时画布已经出现，引擎却仍持有 null，
   * 表现为「弹幕开关是开、按钮也显示弹幕开，但画面上一条弹幕都没有」。
   *
   * 另外用 ResizeObserver 持续跟踪画布尺寸：首次绑定时 DOM 可能还没完成
   * 布局，getBoundingClientRect() 会返回 0，导致画布停在默认 300x150。
   */
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    if (!danmakuEnabled) return
    const canvas = canvasRef.current
    engine.setCanvas(canvas)
    /* 注入 video 引用，避免渲染循环每帧 document.querySelector。
     * 引擎内部会校验 isConnected，元素被替换时会自动重新查找。 */
    engine.attachVideo(videoRef.current)
    const handleResize = (): void => engine.resize()
    window.addEventListener('resize', handleResize)
    // 布局完成后再校正一次
    requestAnimationFrame(() => engine.resize())
    // 容器尺寸变化（侧边栏收起/展开、窗口化）时也重新适配
    let ro: ResizeObserver | null = null
    if (canvas && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => engine.resize())
      ro.observe(canvas)
    }
    return () => {
      window.removeEventListener('resize', handleResize)
      ro?.disconnect()
    }
  }, [danmakuEnabled])

  /* ---------- 载入弹幕 ----------
   * 合并了原来两个都调用 engine.load(danmaku) 的 effect。
   *
   * 原实现的问题：
   *   1. 挂载/换视频时两个 effect 都跑，上万条弹幕的 measureText 做两遍
   *   2. danmakuOpacity 在第二个 effect 的依赖里，而透明度根本不影响
   *      文字宽度和轨道计算 —— 在设置页拖动不透明度滑块（step 0.05）时，
   *      每个刻度都触发一次全量重测 + 重排，主线程直接卡住，滑块拖不动
   *
   * 现在拆成两个职责清晰的 effect：
   *   - 「数据」：只在 danmaku 变化时 load（换视频/首次载入）
   *   - 「配置」：只赋值 + 开关循环；仅字号/区域变化才需要重载
   */
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.load(danmaku)
  }, [danmaku])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    // 纯绘制属性：直接赋值，不触发重建
    engine.opacity = danmakuOpacity
    engine.speed = danmakuSpeed
    // 字号/区域影响轨道布局，需要重新载入（宽度有缓存，代价可控）
    engine.fontSizeScale = danmakuFontScale
    engine.displayArea = danmakuArea
    engine.load(danmaku)
    if (danmakuEnabled) engine.start()
    else engine.stop()
    return () => engine.stop()
    // 注意：danmaku 故意不进依赖 —— 换视频由上面那个 effect 负责，
    // 避免换视频时两个 effect 各 load 一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [danmakuEnabled, danmakuOpacity, danmakuArea, danmakuFontScale, danmakuSpeed])

  /* ---------- 音视频同步 ---------- */
  useEffect(() => {
    const video = videoRef.current
    const audio = audioRef.current
    if (!video) return

    const syncAudio = (): void => {
      if (!audio) return
      const rate = video.playbackRate || 1

      /* ---------- 视频未就绪时绝不校正 ----------
       * 这是「声音重复」最隐蔽的来源。
       * 拖动进度条后 <video> 会进入 seeking 状态（readyState=1），
       * 此时 video.currentTime 停在目标点不动，而 <audio> 可能已经
       * seek 完成并继续往前走。如果这时按「偏差 > 0.3s」去给
       * audio.currentTime 赋值，就是一次多余的音频 seek：
       * 音频解码器会从新位置重播一小段，听感上就是「重复一声」。
       *
       * 实测（拖到 50%）：video.seeking 在 8021ms，video.seeked 在 8481ms，
       * 中间 460ms 里 video.currentTime 冻结，而 audio 已经跑起来，
       * syncAudio 在 8745ms 又赋了一次值 → 第二次音频 seek。
       *
       * 因此只要视频还在 seek 或数据不足，就完全不碰 audio.currentTime。
       */
      if (video.seeking || video.readyState < 2) {
        if (Math.abs((audio.playbackRate || 1) - rate) > 0.01) audio.playbackRate = rate
        return
      }

      /* ---------- seek 冷静期 ----------
       * 用户拖/点进度条后，video 与 audio 都会进入 seeking 状态，
       * currentTime 在几十到几百毫秒内不会推进（正在重新解码）。
       * 此时若按「偏差过大」去反复给 audio.currentTime 赋值，
       * 每次赋值都会重新触发一次音频 seek 并重播一小段，
       * 听感上就是「快进时重复一声」。
       * 因此 seek 后 600ms 内不做偏差校正，让两端自然稳定。
       */
      if (Date.now() < seekingUntilRef.current) {
        // 仍需保证倍速一致（不涉及时间跳转，不会产生重复声）
        if (Math.abs((audio.playbackRate || 1) - rate) > 0.01) audio.playbackRate = rate
        return
      }

      /* ---------- 音频健康检测 ----------
       * 实测出现过：播放到一半 <audio> 进入 error 状态
       * （error.code=4 Format error，networkState=3 无源），
       * 表现为「突然没声音」，而视频照常播放。
       * 这里一旦发现音频出错/掉线就主动重载，而不是等用户手动切清晰度。
       */
      if (audio.error) {
        const now = Date.now()
        if (now - lastAudioRecoverRef.current > 3000) {
          lastAudioRecoverRef.current = now
          console.warn('[audio] 检测到错误，尝试恢复', audio.error.code, audio.error.message)
          try {
            audio.load()
            audio.currentTime = video.currentTime
            if (!video.paused) void audio.play().catch(() => {})
          } catch {
            /* 忽略 */
          }
        }
        return
      }

      /* ---------- 「视频在播但音频暂停」自动恢复 ----------
       * 这是「刷视频第一个视频有概率没声音」的主要成因：
       * audio.play() 的 promise 被 autoplay 策略拒绝、或被上一次
       * load() 的 AbortError 打断后，音频就永久停在 paused，
       * 而视频正常播放，用户只能看到画面听不到声音。
       *
       * 之前 play() 的失败被 .catch(() => {}) 静默吞掉，所以完全没有
       * 任何日志和补救。这里每个同步周期（2 秒）检查一次：
       * 视频在播 + 音频暂停 + 用户没手动暂停 + 音频已就绪 → 重新启动。
       */
      if (!video.paused && !video.ended && audio.paused && !userPausedRef.current) {
        if (audio.readyState >= 2 && audio.src) {
          // 限制恢复频率，避免和用户操作/缓冲逻辑打架
          const now = Date.now()
          if (now - lastAudioRecoverRef.current > 1500) {
            lastAudioRecoverRef.current = now
            console.warn('[audio] 视频在播但音频暂停，自动恢复')
            // 对齐时间后再播，避免恢复后音画不同步
            if (Math.abs(audio.currentTime - video.currentTime) > 0.5) {
              try {
                audio.currentTime = video.currentTime
              } catch {
                /* 忽略 */
              }
            }
            void audio.play().catch(() => {})
          }
        }
      }
      // 视频在播但音频被卡住（既没暂停也没在推进）
      if (!video.paused && !audio.paused && !audio.ended) {
        if (audio.readyState >= 2 && audio.currentTime > 0) {
          const moved = Math.abs(audio.currentTime - lastAudioTimeRef.current) > 0.001
          if (moved) {
            lastAudioTimeRef.current = audio.currentTime
            stuckAudioCountRef.current = 0
          } else {
            stuckAudioCountRef.current++
            // 连续 4 次（约 8 秒）不推进 → 认为卡死，重载
            if (stuckAudioCountRef.current >= 4) {
              stuckAudioCountRef.current = 0
              const now = Date.now()
              if (now - lastAudioRecoverRef.current > 3000) {
                lastAudioRecoverRef.current = now
                console.warn('[audio] 检测到卡死，尝试恢复')
                try {
                  audio.load()
                  audio.currentTime = video.currentTime
                  void audio.play().catch(() => {})
                } catch {
                  /* 忽略 */
                }
              }
            }
          }
        }
      }

      // 启动后 1.5 秒内用严格容差：此时音视频是并行启动的，
      // 音频解码器可能晚几十到几百毫秒才真正出声，需要尽快拉齐，
      // 否则用户会感到「先画面后声音」。这里用 0.15s 容差快速校正。
      const sinceStart = Date.now() - srcChangedAtRef.current
      if (sinceStart < 1500) {
        if (Math.abs(audio.currentTime - video.currentTime) > 0.15) {
          try {
            audio.currentTime = video.currentTime
          } catch {
            /* 忽略 */
          }
        }
        if (audio.paused && !video.paused) void audio.play().catch(() => {})
        if (Math.abs((audio.playbackRate || 1) - rate) > 0.01) audio.playbackRate = rate
        return
      }

      /* ---------- 稳定播放阶段：分级校正 ----------
       * 每次给 audio.currentTime 赋值都是一次真实的音频 seek，
       * 解码器会从新位置重新起播一小段（约 50~200ms），
       * 听感上就是「声音重复/卡一下」。所以绝不能为了几十毫秒的偏差
       * 去频繁硬校正，必须分级处理：
       *
       *   |drift| < 0.25s（倍速 0.6s）  → 忽略，人耳完全无感
       *   0.25~0.8s                     → 微调 playbackRate 慢慢追，不 seek
       *   > 0.8s                        → 硬校正（此时已明显不同步，必须拉齐）
       *
       * 微调倍速是「无感」的：把音频速率临时乘 1.02 或 0.98，
       * 追赶过程完全听不出来，却能在几秒内把偏差消掉，且零 seek 开销。
       */
      const drift = audio.currentTime - video.currentTime
      const absDrift = Math.abs(drift)
      // 倍速播放时解码速度差异更明显，整体放宽，避免频繁干预
      const hardThreshold = rate > 1.05 ? 1.5 : 0.8
      const softThreshold = rate > 1.05 ? 0.6 : 0.25

      if (absDrift > hardThreshold) {
        // 偏差过大：直接对齐（此时不校正会明显音画不同步）
        try {
          audio.currentTime = video.currentTime
        } catch {
          /* 忽略 */
        }
        audio.playbackRate = rate
      } else if (absDrift > softThreshold) {
        // 中等偏差：用 ±3% 的速率微调，让它自然追上，避免任何 seek
        const nudge = drift > 0 ? rate * 0.97 : rate * 1.03
        if (Math.abs((audio.playbackRate || 1) - nudge) > 0.005) {
          audio.playbackRate = nudge
        }
      } else if (Math.abs((audio.playbackRate || 1) - rate) > 0.005) {
        // 偏差已进入无感区间：恢复正常速率
        audio.playbackRate = rate
      }
    }

    /* ---------- 音视频启动 ----------
     * 目标：既不能「先画面后声音」差太多，也不能让用户等太久看不到画面。
     *
     * 做法：
     *   1. 立刻 video.play() —— 首帧已解码，几乎瞬时出画（用户马上有反馈）
     *   2. 同时立刻 audio.play() —— 并行启动，不去等它
     *   3. 音频若因解码器启动慢而落后，用 drift 校正把差距压到 150ms 内
     *
     * 之前版本让画面等音频就绪（门控 320ms），结果切换时白等 300ms，
     * 观感就是「滚过去停顿一下」。现在改为并行启动 + 事后校正。
     */
    let started = false

    const startPlaybackTogether = (): void => {
      started = false

      // 没有音频轨 → 只播画面
      if (!audio || !audio.src) {
        const pv = video.play()
        if (pv && typeof pv.catch === 'function') pv.catch(() => {})
        return
      }

      // 对齐音频初始状态
      audio.volume = video.volume
      audio.muted = video.muted
      audio.playbackRate = video.playbackRate
      try {
        audio.currentTime = video.currentTime
      } catch {
        /* 元数据未就绪时忽略 */
      }

      // 并行启动：两者都在同一个任务里发起，间隔只有几毫秒
      const pv = video.play()
      if (pv && typeof pv.catch === 'function') pv.catch(() => {})

      /* ---------- 视频启动失败保护 ----------
       * 用户反馈的「只有声音没有画面」有两个来源：
       *   1) 视频源加载失败（触发 error → onError 已处理）
       *   2) video.play() 被拒绝或立刻失败，但音频正常出声
       * 第 2 种没有任何事件上报，只能主动检测。
       * 这里在启动后 1.2 秒检查：音频在播但视频没在播/没画面 → 判为异常。
       */
      const pvCheck = setTimeout(() => {
        const v = videoRef.current
        const au = audioRef.current
        if (!v || !au) return
        if (au.paused || v.ended) return
        // 音频在播，但视频暂停或一直没有解码出画面
        if (v.paused || (v.readyState < 2 && v.currentTime < 0.1)) {
          console.warn('[start] 音频已播但视频未启动，尝试恢复画面', {
            vPaused: v.paused,
            vRs: v.readyState,
            vErr: v.error?.code
          })
          void v.play().catch(() => {})
        }
      }, 1200)

      /* ---------- 音频启动：必须确认真的播起来了 ----------
       * 之前是 `audio.play().catch(() => {})`，把失败**完全吞掉**。
       * 一旦 play() 被 autoplay 策略拒绝、或被上一次 load() 打断
       * 抛 AbortError，音频就永久停在 paused 状态，而视频照常播放
       * —— 用户看到的就是「第一个视频有概率没声音」。
       *
       * 这里改成：记录 promise 结果，失败时做一次带重试的兜底启动。
       */
      const pa = audio.play()
      if (pa && typeof pa.catch === 'function') {
        pa.catch((err: Error) => {
          console.warn('[start] 音频启动失败', err?.name, err?.message)
          // AbortError 通常是 load()/改 src 打断，等下一拍重试即可
          // NotAllowedError 是 autoplay 策略，需要用户手势，但主进程已加
          // --autoplay-policy=no-user-gesture-required，这里仍兜底重试
          retryAudioPlay(3)
        })
      }

      /**
       * 音频启动兜底：最多重试 3 次，间隔递增。
       * 每次重试前确认视频仍在播、音频仍未播，避免和用户的暂停操作打架。
       */
      function retryAudioPlay(timesLeft: number): void {
        if (timesLeft <= 0) return
        setTimeout(
          () => {
            const v = videoRef.current
            const au = audioRef.current
            if (!v || !au) return
            // 视频已停 / 用户手动暂停 → 不要强行启动
            if (v.paused || v.ended || userPausedRef.current) return
            if (!au.paused) return // 已经在播了
            if (!au.src) return
            const p = au.play()
            if (p && typeof p.catch === 'function') {
              p.catch((e: Error) => {
                console.warn('[start] 音频重试失败', timesLeft, e?.name)
                retryAudioPlay(timesLeft - 1)
              })
            }
          },
          300 * (4 - timesLeft)
        )
      }

      started = true
      // 清理：组件卸载或下次启动时取消
      startupCheckRef.current = pvCheck
    }

    const onTimeUpdate = (): void => {
      setProgress(video.currentTime)
      if (video.buffered.length > 0) {
        setBuffered(video.buffered.end(video.buffered.length - 1))
      }
      // 上报进度给父级（刷视频页用来记录「看到哪里」）
      if (onProgress && !video.seeking) {
        onProgress(video.currentTime, video.duration || 0)
      }
      /* 记录本地续播进度。
       *
       * 主进程那边有 3 秒防抖落盘，所以这里可以放心每秒调用多次 ——
       * 真正写盘频率由 playProgress.ts 控制，不会把磁盘写爆。
       *
       * 只在「确实在播放」时记录：拖动进度条时 seeking 为 true，
       * 中途那些位置不该被当成观看进度。 */
      if (!video.seeking && !video.paused && video.currentTime > 0) {
        void window.bili.playProgress
          .save({
            bvid: videoBvidRef.current,
            cid: videoCidRef.current,
            position: video.currentTime,
            duration: video.duration || 0
          })
          .catch(() => {
            /* 进度记录失败不影响播放 */
          })
      }
      syncAudio()
    }

    /* 应用 startTime（父级传入的初始进度）。
     *
     * 在 loadeddata（readyState≥2，首帧已解码）时应用比 loadedmetadata
     * 更可靠：metadata 阶段 duration 刚就绪，某些情况下 seek 会被丢弃。
     * seekedRef 保证整条视频生命周期内只应用一次 ——
     * 之后的换源（切画质）由 resumeTimeRef 机制接管，不会互相打架。
     */
    const applyStartTime = (): void => {
      if (startTime <= 0 || seekedRef.current) return
      if (video.readyState < 2) return
      seekedRef.current = true
      try {
        video.currentTime = startTime
        if (audio) audio.currentTime = startTime
      } catch {
        /* 忽略 */
      }
      // 校验：若没跳过去（duration 未就绪等），400ms 后再试一次
      const gen = srcGenRef.current
      setTimeout(() => {
        // 代次校验：期间又换源了，别把旧进度写到新视频上
        if (gen !== srcGenRef.current) return
        const v = videoRef.current
        if (!v || v.ended) return
        if (Math.abs(v.currentTime - startTime) > 2 && !v.seeking) {
          try {
            v.currentTime = startTime
            const a = audioRef.current
            if (a) a.currentTime = startTime
          } catch {
            /* 忽略 */
          }
        }
      }, 400)
    }

    const onLoaded = (): void => {
      setDuration(video.duration || 0)
      applyStartTime()
    }

    const onPlay = (): void => {
      setPlaying(true)
      // 兜底：浏览器自动播放策略可能在 play() 时把 muted 置 true。
      // 用户没有主动静音过就恢复有声，避免"有画面没声音"。
      if (!userMutedRef.current && video.muted) {
        video.muted = false
        if (audio) audio.muted = false
        setMuted(false)
      }
      if (audio) {
        // 注意：这里不要无条件 audio.currentTime = video.currentTime。
        // 启动时音频是「先走」的，视频刚 play 时 currentTime 还接近 0，
        // 强行对齐会把已经出声的音频拉回起点，造成声音卡顿/重来。
        // 只在确实有明显漂移时才校正。
        if (Math.abs(audio.currentTime - video.currentTime) > 0.5) {
          try {
            audio.currentTime = video.currentTime
          } catch {
            /* 忽略 */
          }
        }
        audio.volume = video.volume
        audio.muted = video.muted
        if (audio.paused) void audio.play().catch(() => {})
      }
    }
    const onPause = (): void => {
      setPlaying(false)
      // 切源过程中（pendingPlay 为 true）不要暂停音频，否则会打断整个播放
      if (!pendingPlayRef.current) audio?.pause()
      // 暂停时立刻补报进度，避免用户关窗口时丢失
      reportProgress(true)
    }
    const onSeeking = (): void => {
      // seek 期间两端都在重新解码，进入冷静期避免偏差校正反复赋值
      seekingUntilRef.current = Date.now() + 600
      /* ---------- 不要在这里对齐 audio ----------
       * seekToRatio / 键盘快进 都已经同时设置了 video 和 audio 的 currentTime，
       * 这里再赋一次同值就是**第二次音频 seek**：
       * <audio> 的 currentTime setter 即使传入相同值也会触发一次真实 seek，
       * 解码器从该位置重播一小段，听感上就是「重复一声」。
       *
       * 实测（拖到 50%）：
       *   +8020ms audio.CT_SET → 313.58  (onSeeking，多余)
       *   +8745ms audio.CT_SET → 313.85  (syncAudio，也是多余)
       * 两次都是多余的。onSeeking 只需进入冷静期即可。
       *
       * 唯一的例外：其他途径（如浏览器原生 seek、拖动系统进度条）
       * 导致两端偏差极大时，才补一次对齐。
       */
      if (audio && Math.abs(audio.currentTime - video.currentTime) > 1.0) {
        audio.currentTime = video.currentTime
      }
    }
    const onRateChange = (): void => {
      if (audio) audio.playbackRate = video.playbackRate
    }
    const onVolumeChange = (): void => {
      if (audio) {
        audio.volume = video.volume
        audio.muted = video.muted
      }
      volumeRef.current = video.volume
      // 注意：这里不推断「用户是否想静音」。
      // 浏览器自动播放策略会擅自把 muted 置 true 并触发 volumechange，
      // 与用户点静音无法区分。用户意图统一在 UI 交互处
      // （静音按钮 / 音量滑块）显式写入 userMutedRef。
      setVolume(video.volume)
      setMuted(video.muted)
    }

    /* ---------- 关键：画面卡顿/缓冲时同步暂停音频 ----------
     * 之前只做了"音频跟随视频时间"，但视频缓冲（waiting/stalled）时
     * <video> 会停住而 <audio> 继续播放，表现为"画面卡住只有声音"。
     * 这里在缓冲时暂停音频，恢复播放时再对齐并继续。 */
    let buffering = false
    const pauseAudioForBuffer = (): void => {
      if (!audio) return
      // 倍速播放时视频更容易触发 waiting/stalled，此时暂停音频
      // 会造成「卡住」的听感。倍速下保持音频继续播放，
      // 由 syncAudio 在恢复后统一校正时间差。
      if ((video.playbackRate || 1) > 1.05) return
      buffering = true
      audio.pause()
    }
    const resumeAudioAfterBuffer = (): void => {
      if (!audio) return
      buffering = false
      /* seek 引起的 waiting 也会走到这里。此时两端已经由 seekToRatio 对齐，
         再赋一次 audio.currentTime 就是多余的第二次 seek（听感上是重复一声）。
         冷静期内只恢复播放，不动时间。
         另外：视频未就绪时也不动时间（同 syncAudio 的理由）。 */
      if (Date.now() >= seekingUntilRef.current && !video.seeking && video.readyState >= 2) {
        // 只有偏差确实明显时才对齐，避免微小误差造成额外音频 seek
        if (Math.abs(audio.currentTime - video.currentTime) > 0.5) {
          audio.currentTime = video.currentTime
        }
      }
      if (!video.paused) void audio.play().catch(() => {})
    }
    const onWaiting = (): void => {
      setWaitingData(true)
      pauseAudioForBuffer()
    }
    const onStalled = (): void => pauseAudioForBuffer()

    /* ---------- 缓冲超时兜底 ----------
     * 有些 CDN 节点会「假连接」：不报 error、不发数据、也不触发 stalled，
     * 只是永远停在 waiting。此时 buffering 转圈会一直转下去，
     * 用户看到的就是「无缘无故卡住不动」。
     * 这里给 waiting 加一个超时：超过 8 秒仍无进展就主动 reload 当前源，
     * 让浏览器重新建立连接（多数情况下换个连接就恢复了）。
     */
    let bufferWatchdog: ReturnType<typeof setTimeout> | null = null
    const clearBufferWatchdog = (): void => {
      if (bufferWatchdog) {
        clearTimeout(bufferWatchdog)
        bufferWatchdog = null
      }
    }
    const onWaitingWithWatchdog = (): void => {
      onWaiting()
      clearBufferWatchdog()
      bufferWatchdog = setTimeout(() => {
        const v = videoRef.current
        if (!v || v.paused || v.ended || v.seeking) return
        // 仍然卡着（readyState 不足且时间不推进）→ 重新建立连接
        if (v.readyState < 3) {
          const now = Date.now()
          const last = lastTickRef.current
          if (now - last.at > 8000 || Math.abs(v.currentTime - last.time) < 0.15) {
            console.warn('[buffer-watchdog] 缓冲超时，重新加载当前源')
            if (v.currentTime > 1) resumeTimeRef.current = v.currentTime
            try {
              v.load()
              if (resumeTimeRef.current > 0) {
                const t = resumeTimeRef.current
                resumeTimeRef.current = 0
                v.currentTime = t
              }
              if (!userPausedRef.current) void v.play().catch(() => {})
            } catch {
              /* 忽略 */
            }
          }
        }
      }, 8000)
    }
    const onCanPlayClear = (): void => clearBufferWatchdog()

    /* 统一启动入口。
     * loadeddata（readyState>=2，首帧已解码）比 canplay（>=3，缓冲更充分）
     * 早得多，用它启动能明显缩短「切换后多久出画」。
     * 两者都调，谁先到谁启动，startPlaybackTogether 内部保证只执行一次。 */
    const tryStart = (): void => {
      // 恢复切换前的播放进度
      if (resumeTimeRef.current > 0) {
        const t = resumeTimeRef.current
        resumeTimeRef.current = 0
        try {
          video.currentTime = t
          if (audio) audio.currentTime = t
        } catch {
          /* 忽略 */
        }
        /* 校验 seek 是否真的生效。
         * loadeddata（readyState=2）时一般能立即 seek，但换源后
         * 偶尔会出现 duration 还没就绪导致 seek 被丢弃的情况。
         * 这里 400ms 后检查一次，若明显没跳过去就再设一次，
         * 避免「切完画质还是从头播」。 */
        const gen = srcGenRef.current
        setTimeout(() => {
          // 代次校验：期间又换源了，这个校验已失效
          if (gen !== srcGenRef.current) return
          const v = videoRef.current
          if (!v || v.ended) return
          if (Math.abs(v.currentTime - t) > 2 && !v.seeking) {
            try {
              v.currentTime = t
              const a = audioRef.current
              if (a) a.currentTime = t
            } catch {
              /* 忽略 */
            }
          }
        }, 400)
      }
      if (pendingPlayRef.current) {
        pendingPlayRef.current = false
        startPlaybackTogether()
      }
    }

    const onLoadedData = (): void => {
      setWaitingData(false)
      // loadeddata 时 readyState≥2，是应用 startTime 的最佳时机
      applyStartTime()
      tryStart()
    }
    const onCanPlay = (): void => {
      setWaitingData(false)
      if (buffering) resumeAudioAfterBuffer()
      tryStart()
    }
    const onPlaying = (): void => {
      setPlaying(true)
      setWaitingData(false)
      pendingPlayRef.current = false
      if (buffering) resumeAudioAfterBuffer()
    }

    video.addEventListener('timeupdate', onTimeUpdate)
    video.addEventListener('loadedmetadata', onLoaded)
    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('seeking', onSeeking)
    video.addEventListener('ratechange', onRateChange)
    video.addEventListener('volumechange', onVolumeChange)
    video.addEventListener('waiting', onWaitingWithWatchdog)
    video.addEventListener('stalled', onStalled)
    video.addEventListener('loadeddata', onLoadedData)
    video.addEventListener('canplay', onCanPlay)
    video.addEventListener('playing', onPlaying)
    // 缓冲恢复时清掉看门狗，避免误触发重载
    video.addEventListener('canplay', onCanPlayClear)
    video.addEventListener('playing', onCanPlayClear)
    video.addEventListener('seeked', onCanPlayClear)

    // 每 2 秒强制同步一次音频（防止长期漂移）
    const syncTimer = setInterval(syncAudio, 2000)

    /* 挂载时把「用户偏好音量」真正写到 <video> 元素上。
     *
     * 坑：<video> 新建时 volume 恒为 1.0，而 React 里的 volume state
     * 是 settings.defaultVolume（默认 0.8）。之前没有任何地方做这个对齐，
     * 于是：
     *   - 第一次播放实际是 100% 音量，UI 却显示 80%
     *   - 用户把滑块拖到 30%，state 变了、设置也写了，
     *     但换视频后新元素又是 1.0，UI 却从设置读到 30%
     *     → 「切个分区音量自己变大、UI 还是小的」
     * 这里在挂载时显式写入一次，让实际音量与 UI/设置三者一致。 */
    if (!userMutedRef.current) {
      video.volume = volumeRef.current
      video.muted = false
    } else {
      video.volume = volumeRef.current
      video.muted = true
    }
    if (audio) {
      audio.volume = video.volume
      audio.muted = video.muted
    }

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate)
      video.removeEventListener('loadedmetadata', onLoaded)
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('seeking', onSeeking)
      video.removeEventListener('ratechange', onRateChange)
      video.removeEventListener('volumechange', onVolumeChange)
      video.removeEventListener('waiting', onWaitingWithWatchdog)
      video.removeEventListener('stalled', onStalled)
      video.removeEventListener('loadeddata', onLoadedData)
      video.removeEventListener('canplay', onCanPlay)
      video.removeEventListener('playing', onPlaying)
      video.removeEventListener('canplay', onCanPlayClear)
      video.removeEventListener('playing', onCanPlayClear)
      video.removeEventListener('seeked', onCanPlayClear)
      clearBufferWatchdog()
      clearInterval(syncTimer)
      if (startupCheckRef.current) {
        clearTimeout(startupCheckRef.current)
        startupCheckRef.current = null
      }
    }
  }, [startTime, reportProgress, onProgress])

  /* ---------- 隐藏到托盘 / 托盘菜单「暂停继续」联动 ----------
   * App.tsx 在窗口隐藏到托盘时会派发 'bili:pause-all' 事件。
   *
   * 之前这个事件**没有任何组件监听**（App 里只直接 pause 了 DOM 元素），
   * 结果是：
   *   1. Player 的 playing 状态没更新，UI 仍显示「暂停」图标
   *   2. 更关键的是看门狗（卡死检测）看到 video.paused 后会把
   *      lastTick 重置，但只要 readyState>=2 就会在 8 秒内自动 play()，
   *      于是隐藏到托盘后视频又自己响起来 —— 用户反馈的
   *      「进托盘不会自动暂停」就是这个原因。
   *
   * 这里显式监听事件，并设置 userPausedRef 阻止看门狗自动恢复。
   */
  useEffect(() => {
    const onPauseAll = (): void => {
      const v = videoRef.current
      if (!v) return
      // 标记为「用户意图暂停」，看门狗不得自动恢复
      userPausedRef.current = true
      try {
        v.pause()
      } catch {
        /* 忽略 */
      }
      try {
        audioRef.current?.pause()
      } catch {
        /* 忽略 */
      }
      setPlaying(false)
    }

    const onResumePlay = (): void => {
      const v = videoRef.current
      if (!v) return
      userPausedRef.current = false
      void v.play().catch(() => {})
      const a = audioRef.current
      if (a && !v.muted) void a.play().catch(() => {})
    }

    window.addEventListener('bili:pause-all', onPauseAll)
    window.addEventListener('bili:resume-play', onResumePlay)
    return () => {
      window.removeEventListener('bili:pause-all', onPauseAll)
      window.removeEventListener('bili:resume-play', onResumePlay)
    }
  }, [])

  /* ---------- 卡死看门狗 ----------
   * 某些 CDN 节点会"假连接"：不报错但也不给数据，表现为画面定格、音频继续。
   * 这里检测播放中 currentTime 长时间不推进，自动切换备用源 / 重新加载。 */
  useEffect(() => {
    const timer = setInterval(() => {
      const v = videoRef.current
      if (!v) return
      // 切源后 8 秒内若数据就绪但仍处于暂停，自动恢复播放。
      // 但若用户已手动暂停（userPausedRef），绝不自动恢复。
      if (
        autoPlay &&
        !userPausedRef.current &&
        Date.now() - srcChangedAtRef.current < 8000 &&
        v.paused &&
        !v.ended &&
        v.readyState >= 2
      ) {
        void v.play().catch(() => {})
      }
      if (v.paused || v.ended) {
        lastTickRef.current = { time: v.currentTime, at: Date.now() }
        return
      }
      const now = Date.now()
      const last = lastTickRef.current
      // 正在 seek 时 currentTime 本来就不推进，不算卡死
      if (v.seeking) {
        lastTickRef.current = { time: v.currentTime, at: now }
        return
      }
      if (Math.abs(v.currentTime - last.time) > 0.15) {
        lastTickRef.current = { time: v.currentTime, at: now }
        return
      }

      /* ---------- 卡死恢复 ----------
       * 「假连接」CDN 节点不报 error 也不给数据，表现为画面定格、音频继续。
       *
       * 之前统一等 8 秒才动作，用户感受是「卡了很久才自己好」。
       * 现在按 readyState 分级：
       *   readyState < 3（缓冲不足）→ 4 秒就动手，这是真正的卡顿
       *   readyState >= 3（数据够但时间不走）→ 8 秒，可能是解码器异常
       *
       * 另外修复了一个进度丢失 bug：原先直接 setSrcIdx 切备用源，
       * 但没有保存当前进度，切源后从头开始播（用户看到「跳回开头」）。
       * 这里先把 currentTime 存进 resumeTimeRef，由 videoSrc effect 恢复。
       */
      const stalledMs = v.readyState < 3 ? 4000 : 8000
      if (now - last.at > stalledMs) {
        lastTickRef.current = { time: v.currentTime, at: now }
        // 保存进度，切源后无缝续播
        if (v.currentTime > 1) resumeTimeRef.current = v.currentTime
        if (srcIdx < srcCandidates.length - 1) {
          console.warn('[watchdog] 画面停滞，切换备用源', srcIdx, '→', srcIdx + 1)
          setSrcIdx(srcIdx + 1)
        } else {
          console.warn('[watchdog] 所有源均停滞，强制重载')
          try {
            v.load()
            if (resumeTimeRef.current > 0) {
              const t = resumeTimeRef.current
              resumeTimeRef.current = 0
              v.currentTime = t
            }
            void v.play().catch(() => {})
          } catch {
            /* 忽略 */
          }
        }
      }
    }, 2000)
    return () => clearInterval(timer)
  }, [srcIdx, srcCandidates.length])

  /* ---------- 外部跳转（插件空降、弹幕跳转按钮等） ---------- */
  useEffect(() => {
    if (!seekRequest) return
    const video = videoRef.current
    if (!video) return
    const target = seekRequest.time
    seekingUntilRef.current = Date.now() + 600

    video.currentTime = target
    const a = audioRef.current
    if (a) a.currentTime = target

    /* ---------- 空降后没声音的修复 ----------
     *
     * 根因：这里原来只设了 currentTime 就立刻 play()，但**大跨度 seek**
     * （空降典型场景：从 0 秒直接跳到 10 分钟）会让 <audio> 丢弃当前
     * 缓冲、重新向 CDN 请求目标位置的数据。此刻 a.readyState 还是
     * HAVE_NOTHING，play() 要么直接 reject（AbortError），要么「成功」
     * 但实际没有可解码数据 → 播放器在走、声音没有。
     *
     * 而 onAudioReady 里有 600ms 冷静期（seekingUntilRef），冷静期内
     * 不会重新对齐时间，也不会重试 play，于是声音就一直回不来。
     *
     * 修复：seek 后等音频真正能播（readyState >= 3）再 play，
     * 并显式在 seeked 事件里补一次 play，确保一定能出声。
     * 同时把 seek 前是否在播的状态记下来 —— 用户主动暂停时空降，
     * 不该强行开始播放。
     */
    const wasPlaying = !video.paused

    /** 音频就绪后对齐时间并播放 */
    const startAudio = (): void => {
      const aa = audioRef.current
      const vv = videoRef.current
      if (!aa || !vv) return
      // 对齐到视频当前位置（seek 期间视频可能已经往前走了一点）
      if (Math.abs(aa.currentTime - vv.currentTime) > 0.3) {
        try {
          aa.currentTime = vv.currentTime
        } catch {
          /* 忽略 */
        }
      }
      aa.volume = vv.volume
      aa.muted = vv.muted
      aa.playbackRate = vv.playbackRate
      if (wasPlaying && aa.paused) {
        const p = aa.play()
        if (p && typeof p.catch === 'function') {
          p.catch((e: Error) => {
            console.warn('[audio] 空降后 play 失败，重试', e?.name)
            // 再等一拍重试：解码器可能还需要一点时间
            setTimeout(() => {
              const a2 = audioRef.current
              const v2 = videoRef.current
              if (a2 && v2 && !v2.paused && a2.paused) void a2.play().catch(() => {})
            }, 300)
          })
        }
      }
    }

    /* 三种时机都尝试，谁先到用谁 —— 大跨度 seek 的时序不稳定，
     * 只挂一个事件容易漏。 */
    const onAudioCanPlay = (): void => startAudio()
    if (a) {
      a.addEventListener('canplay', onAudioCanPlay, { once: true })
      a.addEventListener('seeked', onAudioCanPlay, { once: true })
      /* readyState 已经足够时事件不会再触发，直接调用 */
      if (a.readyState >= 3) startAudio()
    }

    if (wasPlaying) void video.play().catch(() => {})

    // 兜底：1.2 秒后如果音频还没跟上，再补一次
    const fallback = setTimeout(startAudio, 1200)

    return () => {
      clearTimeout(fallback)
      if (a) {
        a.removeEventListener('canplay', onAudioCanPlay)
        a.removeEventListener('seeked', onAudioCanPlay)
      }
    }
    // 仅响应 nonce 变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekRequest?.nonce])

  /* ---------- 菜单点击外部自动关闭 ---------- */
  useEffect(() => {
    if (!showRateMenu && !showQualityMenu) return
    const close = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
      if (el?.closest('[class*="menuWrap"]')) return
      setShowRateMenu(false)
      setShowQualityMenu(false)
      setShowDanmakuInput(false)
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [showRateMenu, showQualityMenu])

  /* ---------- 全屏监听 ---------- */
  useEffect(() => {
    const handler = (): void => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  /* ---------- 长按方向键倍速 ----------
   * 与官方客户端一致：按住 ←/→ 期间以 boostRate 连续播放，松开立即恢复原速。
   *
   * 关键点：
   *  - 只改 playbackRate，绝不 seek。之前 ←/→ 被绑成「快进 5 秒」，
   *    和倍速逻辑同时生效就变成「卡一下再跳一下」，观感很差。
   *  - 必须同时设置 audio 的 playbackRate，否则双元素架构下
   *    音视频速度不一致，同步逻辑会反复拉扯音频导致卡顿。
   */
  const boostOrigRateRef = useRef(1)
  const boostingRef = useRef(false)

  const setPlaybackRate = useCallback((r: number): void => {
    const v = videoRef.current
    const a = audioRef.current
    if (v) v.playbackRate = r
    if (a) a.playbackRate = r
  }, [])

  const startBoost = useCallback((): void => {
    const v = videoRef.current
    if (!v || v.paused) return
    if (boostingRef.current) return
    boostOrigRateRef.current = v.playbackRate || 1
    setPlaybackRate(boostRate)
    boostingRef.current = true
    setBoosting(true)
    onBoostingChange?.(true)
  }, [boostRate, setPlaybackRate, onBoostingChange])

  const endBoost = useCallback((): void => {
    if (!boostingRef.current) return
    setPlaybackRate(boostOrigRateRef.current)
    boostingRef.current = false
    setBoosting(false)
    onBoostingChange?.(false)
  }, [setPlaybackRate, onBoostingChange])

  /** 方向键按住状态：用于区分「短按快进」和「长按倍速」 */
  const holdStartRef = useRef<{ at: number; dir: 1 | -1; fired: boolean } | null>(null)
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* ---------- 键盘快捷键 ---------- */
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
      const video = videoRef.current
      if (!video) return

      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault()
          togglePlay()
          break
        /* ? 或 / 打开快捷键帮助。
         * 之前快捷键只存在于代码里，用户完全不知道有哪些 ——
         * 加个帮助面板能把已有能力真正「暴露」出来。 */
        case '?':
        case '/':
          e.preventDefault()
          setShowShortcuts((v) => !v)
          break
        case 'ArrowLeft':
        case 'ArrowRight':
          e.preventDefault()
          // 长按倍速模式：短按 = 快进/快退 5 秒，长按（>220ms）= 连续倍速播放。
          // 与官方客户端一致，既能微调进度，也能长按加速。
          if (holdBoost) {
            if (e.repeat) break // 系统自动重复事件忽略，倍速已由 startBoost 接管
            const dir = e.key === 'ArrowRight' ? 1 : -1
            // 先记下按下时刻和方向，松开时判断是短按还是长按
            holdStartRef.current = { at: Date.now(), dir, fired: false }
            // 延迟启动倍速：超过阈值才算长按，避免每次快进都触发加速
            holdTimerRef.current = setTimeout(() => {
              const st = holdStartRef.current
              if (!st || st.fired) return
              st.fired = true
              startBoost()
            }, 220)
            break
          }
          // 普通模式：快进/快退 5 秒（音视频必须一起 seek）
          {
            const delta = e.key === 'ArrowLeft' ? -5 : 5
            seekingUntilRef.current = Date.now() + 600
            const next = Math.min(
              video.duration || Number.MAX_SAFE_INTEGER,
              Math.max(0, video.currentTime + delta)
            )
            video.currentTime = next
            if (audioRef.current) audioRef.current.currentTime = next
          }
          break
        case 'ArrowUp':
        case 'ArrowDown': {
          // 刷视频页用 ↑/↓ 切换上下条视频，音量调节交给父级统一处理，
          // 这里必须完全退出（不能 preventDefault），否则两套逻辑会同时响应。
          if (disableVolumeKeys) return
          e.preventDefault()
          const step = e.key === 'ArrowUp' ? 0.1 : -0.1
          const next = Math.min(1, Math.max(0, Math.round((video.volume + step) * 100) / 100))
          video.volume = next
          // 调节音量时若处于静音状态，自动取消静音（否则调了没声音，很困惑）
          if (next > 0 && video.muted) {
            video.muted = false
            userMutedRef.current = false
          }
          if (audioRef.current) {
            audioRef.current.volume = next
            audioRef.current.muted = video.muted
          }
          volumeRef.current = next
          /* 键盘调音量不再写回 settings.defaultVolume。
           *
           * 原来这里会 updateSettings，导致「临时把某个视频音量调小」
           * 会永久改掉设置里的默认音量。音量属于当前播放会话，
           * 想改默认值请去设置页。 */
          // 显示轻量音量提示（右下角小条，不遮挡画面）
          showVolumeHint(next)
          break
        }
        case 'm':
          video.muted = !video.muted
          break
        case 'f':
          // 与全屏按钮保持一致：有自定义全屏（如刷视频页整页全屏）时优先用它，
          // 否则按钮走自定义全屏、快捷键只把播放器盒子全屏，同一功能两种结果。
          if (onCustomFullscreen) onCustomFullscreen()
          else toggleFullscreen()
          break
        case 'p':
          /* togglePip 定义在本 effect 之后（依赖它自己用到的一些状态），
           * 直接引用会撞上 TDZ。用 ref 间接调用，effect 里只读 ref。 */
          void pipActionRef.current?.()
          break
        case 'd':
          setShowDanmakuInput((v) => !v)
          break
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current)
        holdTimerRef.current = null
      }
      const st = holdStartRef.current
      holdStartRef.current = null
      if (!st) return
      if (st.fired) {
        // 长按结束：恢复原速
        endBoost()
        return
      }
      // 短按（未达到长按阈值）：执行快进/快退 5 秒
      const v = videoRef.current
      if (!v) return
      seekingUntilRef.current = Date.now() + 600
      const next = Math.min(
        v.duration || Number.MAX_SAFE_INTEGER,
        Math.max(0, v.currentTime + st.dir * 5)
      )
      v.currentTime = next
      if (audioRef.current) audioRef.current.currentTime = next
    }
    // 失焦时兜底恢复，防止按住时切窗口导致一直高速播放
    const onBlur = (): void => {
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current)
        holdTimerRef.current = null
      }
      holdStartRef.current = null
      endBoost()
    }

    window.addEventListener('keydown', handler)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', handler)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      if (holdTimerRef.current) {
        clearTimeout(holdTimerRef.current)
        holdTimerRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    holdBoost,
    boostRate,
    startBoost,
    endBoost,
    // 下面几个原来漏了：disableVolumeKeys 恒定所以只是隐患，
    // 但 onCustomFullscreen 影响 f 键行为，必须进依赖
    onCustomFullscreen,
    disableVolumeKeys
  ])

  const togglePlay = useCallback((): void => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      // 用户主动恢复播放，清除手动暂停标记
      userPausedRef.current = false
      void video.play().catch(() => {})
    } else {
      // 用户手动暂停：标记，禁止看门狗自动恢复
      userPausedRef.current = true
      video.pause()
    }
  }, [])

  /* ================= 画中画 =================
   *
   * 桌面客户端看视频时「切出去干别的，画面缩到角落继续放」是刚需，
   * 网页版靠浏览器按钮，客户端里原来完全没有入口。
   *
   * 用原生 Picture-in-Picture API，不自己画浮窗：
   *   - 系统级浮窗可以浮在任何应用之上，自己画的做不到
   *   - 支持 Windows 的媒体控制中心、任务栏预览
   *   - 用户按 Esc / 点 × 关闭时，浏览器会自动退出 PiP，
   *     我们监听 leavepictureinpicture 同步状态即可
   *
   * 注意：进入 PiP 后弹幕画布**不会**跟着进去（弹幕是独立的 canvas
   * 叠在 video 上方）。这是有意为之 —— PiP 窗口很小，弹幕挤在里面
   * 反而看不清。 */
  const [pipSupported] = useState<boolean>(() => {
    try {
      return typeof document !== 'undefined' && 'pictureInPictureEnabled' in document
        ? (document as Document & { pictureInPictureEnabled: boolean }).pictureInPictureEnabled
        : false
    } catch {
      return false
    }
  })
  const [inPip, setInPip] = useState(false)

  const togglePip = useCallback(async (): Promise<void> => {
    const video = videoRef.current
    if (!video || !pipSupported) return
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
      } else {
        await video.requestPictureInPicture()
      }
    } catch (err) {
      /* 常见失败原因：用户没和页面交互过、视频还没元数据。
       * 给个提示比静默好，否则用户以为按钮坏了。 */
      toast((err as Error).message || '画中画启动失败', 'error')
    }
  }, [pipSupported, toast])

  /* 给键盘 effect 用的间接引用（键盘 effect 在本函数定义之前） */
  useEffect(() => {
    pipActionRef.current = togglePip
  }, [togglePip])

  /* 监听 PiP 状态：用户点浮窗的 × 或按 Esc 时同步按钮态 */
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const onEnter = (): void => setInPip(true)
    const onLeave = (): void => setInPip(false)
    video.addEventListener('enterpictureinpicture', onEnter)
    video.addEventListener('leavepictureinpicture', onLeave)
    return () => {
      video.removeEventListener('enterpictureinpicture', onEnter)
      video.removeEventListener('leavepictureinpicture', onLeave)
    }
  }, [])

  /* ================= 媒体键 / 托盘控制 =================
   *
   * 把「当前播放器」登记到全局，让主进程的媒体键和托盘菜单能找到它。
   *
   * 依赖里放 togglePlay 和 onNext/onPrev：这些变了要重新登记，
   * 否则会调用到旧的闭包（比如切换视频后 onNext 指向上一集的下一集）。
   */
  useEffect(() => {
    const target = {
      toggle: togglePlay,
      next: onNext,
      prev: onPrev
    }
    registerMediaTarget(target)
    return () => unregisterMediaTarget(target)
  }, [togglePlay, onNext, onPrev])

  /* 主进程发来的媒体键事件 → 转发到对应动作。
   *
   * 只在组件挂载时订阅一次，具体动作通过 ref 间接调用，
   * 避免 onNext 变化时反复订阅/退订。 */
  const mediaActionsRef = useRef({ toggle: togglePlay, next: onNext, prev: onPrev })
  useEffect(() => {
    mediaActionsRef.current = { toggle: togglePlay, next: onNext, prev: onPrev }
  }, [togglePlay, onNext, onPrev])

  useEffect(() => {
    const offs: Array<() => void> = []
    offs.push(window.bili.window.onTogglePlay(() => mediaActionsRef.current.toggle()))
    offs.push(window.bili.window.onMediaNext(() => mediaActionsRef.current.next?.()))
    offs.push(window.bili.window.onMediaPrev(() => mediaActionsRef.current.prev?.()))
    return () => {
      for (const off of offs) off()
    }
  }, [])

  /* 同步当前视频标识到 ref（供 onTimeUpdate 记录进度用） */
  useEffect(() => {
    videoBvidRef.current = videoBvid ?? ''
    videoCidRef.current = videoCid ?? 0
  }, [videoBvid, videoCid])

  const toggleFullscreen = useCallback(async (): Promise<void> => {
    const el = containerRef.current
    if (!el) return
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      await el.requestFullscreen()
    }
  }, [])

  /* 进度条跳转统一走 seekToRatio。
     注意：不要再额外绑 onClick 做 seek —— 那会让同一次点击跳转两次，
     第二次把已经播放了 ~100ms 的进度又拉回去，听感上就是「重复一声」。

     拖动节流：pointerdown / pointermove 只做 UI 预览（setProgress），
     pointerup 才通过 commitSeek 一次性写 media.currentTime。
     这样整个拖动过程只产生 1 次真实 seek，而不是上百次。 */

  /** 进度条拖拽与悬停预览 */
  const [hover, setHover] = useState<{ ratio: number; x: number } | null>(null)
  const [shot, setShot] = useState<VideoShot | null>(null)
  /** 雪碧图里每个格子是否有画面（canvas 亮度探测得出，null=尚未探测完） */
  const [validTiles, setValidTiles] = useState<boolean[] | null>(null)
  const draggingRef = useRef(false)
  /**
   * 拖动期间待提交的目标进度（秒）。
   *
   * 为什么需要它：pointermove 在拖动时约 60~120Hz，如果每个事件都写
   * video.currentTime，等于每秒发起上百次真实解码器 seek（<video> 要
   * 重新拉分片、重初始化解码器，<audio> 要重新起播一小段）。
   * 实测表现为：进度条跟手但画面卡成幻灯片、松手后爆音/回跳；
   * 而且 seekingUntilRef 被反复续期，syncAudio 的校正全程被跳过。
   *
   * 正确做法：拖动中只更新 UI 预览（setProgress），松手时一次性提交。
   */
  const pendingSeekRef = useRef<number | null>(null)

  /** 真正执行 seek（只在松手 / 单击时调用） */
  const commitSeek = useCallback((t: number): void => {
    const video = videoRef.current
    if (!video || !Number.isFinite(t)) return
    // 进入 seek 冷静期：这段时间内 syncAudio 不做偏差校正，
    // 否则会反复给 audio.currentTime 赋值，导致快进时重复出声。
    seekingUntilRef.current = Date.now() + 600
    try {
      video.currentTime = t
      if (audioRef.current) audioRef.current.currentTime = t
    } catch {
      /* 忽略 */
    }
    setProgress(t)
  }, [])

  /**
   * 进度条定位。
   * @param commit 为 true 时立即真实 seek（单击）；false 时只预览（拖动中）
   */
  const seekToRatio = useCallback(
    (clientX: number, el: HTMLElement, commit = true): void => {
      if (!duration) return
      const rect = el.getBoundingClientRect()
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
      const t = ratio * duration
      if (commit) {
        pendingSeekRef.current = null
        commitSeek(t)
      } else {
        // 拖动中：只记下目标 + 更新进度条/时间文字，不碰媒体元素
        pendingSeekRef.current = t
        setProgress(t)
      }
    },
    [duration, commitSeek]
  )

  // 获取缩略图（受设置开关控制）
  useEffect(() => {
    if (!settings.showProgressThumbnail) {
      setShot(null)
      return
    }
    const bvid = videoBvid
    const cid = videoCid
    if (!bvid || !cid) return
    let cancelled = false
    void (async () => {
      try {
        const res = await window.bili.videoShot({ bvid, cid })
        if (!cancelled && res.ok) setShot(res.data)
      } catch {
        /* 忽略 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [videoBvid, videoCid, settings.showProgressThumbnail])

  /* ---------- 探测雪碧图里哪些格子真的有画面 ----------
   *
   * 为什么需要这一步：B 站返回的 index 数组长度经常和实际有画面的格子数对不上。
   * 实测 105 秒的视频返回 22 个时间点，但雪碧图只有前 19 格有画面，
   * 第 19 格之后全是纯黑。悬停到后半段就会看到一片黑。
   *
   * 光靠接口字段无法判断（index 长度、时长、分片数都对不上），所以这里
   * 直接把雪碧图缩成 xLen×yLen 的小图，用 canvas 读每个像素的亮度 ——
   * 一个像素正好对应一个格子。亮度接近 0 的就是空槽。
   *
   * 实测 B 站图床允许跨域读取（crossOrigin=anonymous 后 getImageData 不抛错），
   * 所以这条路可行。万一将来被 CORS 挡住，就退化为「不裁剪」，至少不影响主流程。 */
  useEffect(() => {
    if (!shot) {
      setValidTiles(null)
      return
    }
    let cancelled = false
    const { images, xLen, yLen } = shot

    void (async () => {
      const perSheet = xLen * yLen
      const total = images.length * perSheet
      const valid: boolean[] = new Array(total).fill(true)

      for (let s = 0; s < images.length; s++) {
        const ok = await new Promise<boolean[]>((resolve) => {
          const img = new Image()
          img.crossOrigin = 'anonymous'
          const timer = setTimeout(() => resolve(new Array(perSheet).fill(true)), 6000)
          img.onload = (): void => {
            clearTimeout(timer)
            try {
              const c = document.createElement('canvas')
              c.width = xLen
              c.height = yLen
              const ctx = c.getContext('2d', { willReadFrequently: false })
              if (!ctx) {
                resolve(new Array(perSheet).fill(true))
                return
              }
              // 缩放绘制：每个像素 = 一个格子的平均色
              ctx.drawImage(img, 0, 0, xLen, yLen)
              const data = ctx.getImageData(0, 0, xLen, yLen).data
              const out: boolean[] = []
              for (let i = 0; i < perSheet; i++) {
                const r = data[i * 4]
                const g = data[i * 4 + 1]
                const b = data[i * 4 + 2]
                const lum = 0.299 * r + 0.587 * g + 0.114 * b
                // 阈值 8：纯黑槽实测亮度为 0，正常画面普遍在 50 以上
                out.push(lum > 8)
              }
              resolve(out)
            } catch {
              // CORS 被拒：当作全部有效，退化为原行为
              resolve(new Array(perSheet).fill(true))
            }
          }
          img.onerror = (): void => {
            clearTimeout(timer)
            resolve(new Array(perSheet).fill(true))
          }
          img.src = images[s]
        })
        if (cancelled) return
        for (let i = 0; i < perSheet; i++) valid[s * perSheet + i] = ok[i]
      }

      if (!cancelled) setValidTiles(valid)
    })()

    return () => {
      cancelled = true
    }
  }, [shot])

  /** 计算悬停位置对应的缩略图样式（按目标尺寸等比缩放） */
  const hoverPreview = useMemo(() => {
    if (!hover || !duration) return null
    const time = hover.ratio * duration
    if (!shot || shot.times.length === 0) return { time, style: null as React.CSSProperties | null }

    /* 用「格子序号 → 时间点」查表，而不是 time / interval 算。
     *
     * 为什么：B 站返回的 index 数组开头有重复项，长度也可能和实际有画面的
     * 格子数不一致。按间隔算会把秒数直接当成格子序号，悬停到 22 秒就去取
     * 第 22 格 —— 而那格是黑的。这正是「只有开头一段有缩略图、后面全黑」
     * 的原因。
     *
     * 这里改成二分查找：在 times 里找最后一个 <= time 的项。实测该数组
     * 在所有样本视频上都单调递增，二分是安全的。 */
    const times = shot.times
    let idx: number
    if (time <= times[0]) {
      idx = 0
    } else {
      let lo = 0
      let hi = times.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (times[mid] <= time) lo = mid
        else hi = mid - 1
      }
      idx = lo
    }

    /* 若这个格子经 canvas 探测确认是空槽，就往前找最近的有效格子。
     * 找不到（整段都没图）则显示「无预览」。
     * 这一步是必须的：接口给的 index 长度靠不住，只能靠实际像素判断。 */
    if (validTiles && validTiles[idx] === false) {
      let found = -1
      for (let i = idx - 1; i >= 0; i--) {
        if (validTiles[i]) {
          found = i
          break
        }
      }
      if (found < 0) return { time, style: null as React.CSSProperties | null, noCoverage: true }
      idx = found
    }

    // 缩略图展示尺寸（小图，避免遮挡画面）
    const DISP_W = 128
    const DISP_H = Math.round((shot.ySize / shot.xSize) * DISP_W) // 按原始比例

    const perSheet = shot.xLen * shot.yLen
    const sheetIdx = Math.floor(idx / perSheet)
    const tile = idx % perSheet
    const col = tile % shot.xLen
    const row = Math.floor(tile / shot.xLen)

    // 分片越界时（理论上不会，主进程已按分片数截断）退化为不显示
    if (sheetIdx >= shot.images.length) return { time, style: null as React.CSSProperties | null }
    const url = shot.images[sheetIdx]

    // 关键：先放大雪碧图到 (xLen*DISP_W) × (yLen*DISP_H)，再按格子偏移
    return {
      time,
      style: {
        width: DISP_W,
        height: DISP_H,
        backgroundImage: `url(${url})`,
        backgroundSize: `${shot.xLen * DISP_W}px ${shot.yLen * DISP_H}px`,
        backgroundPosition: `-${col * DISP_W}px -${row * DISP_H}px`
      } as React.CSSProperties
    }
  }, [hover, duration, shot, validTiles])

  /* 控制栏显隐变化时通知外部（详情页据此隐藏返回按钮等区域的光标） */
  useEffect(() => {
    onControlsHiddenChange?.(!showControls)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showControls])

  /* 外部强制显示控制栏时（例如自动连播倒计时浮层出现），
   * 立刻恢复控制栏与光标，并重置隐藏计时器。
   * 否则浮层出现时控制栏可能已隐藏，光标是 none，用户看不到鼠标指针。 */
  useEffect(() => {
    if (!forceShowControls) return
    setShowControls(true)
    if (hideTimer.current) {
      clearTimeout(hideTimer.current)
      hideTimer.current = null
    }
  }, [forceShowControls])

  const handleMouseMove = (): void => {
    setShowControls(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      if (!videoRef.current?.paused) setShowControls(false)
    }, 2500)
  }

  /** 鼠标进入播放器：展开控制条并保持 */
  const handleMouseEnter = (): void => {
    setShowControls(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
  }

  /** 鼠标离开播放器：立即收起（进度条随之下沉） */
  const handleMouseLeave = (): void => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    setShowControls(false)
  }

  /* ---------- 键盘调节音量提示 ----------
   * 用方向键调音量时，右下角显示一条轻量提示（音量图标 + 百分比 + 细进度条）。
   * 刻意做得小、靠边、半透明，不遮挡画面中部内容。
   */
  const [volumeHint, setVolumeHint] = useState<number | null>(null)
  const volumeHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showVolumeHint = (v: number): void => {
    setVolumeHint(v)
    if (volumeHintTimer.current) clearTimeout(volumeHintTimer.current)
    volumeHintTimer.current = setTimeout(() => setVolumeHint(null), 1100)
  }
  useEffect(() => {
    return () => {
      if (volumeHintTimer.current) clearTimeout(volumeHintTimer.current)
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [])

  /* ---------- 移动端手势：横滑进度 / 左滑亮度 / 右滑音量 ---------- */
  const touchStartRef = useRef<{ x: number; y: number; t: number; startTime: number; startVolume: number } | null>(null)
  const [brightness, setBrightness] = useState(1)
  const [gestureHint, setGestureHint] = useState<{ text: string; value: number } | null>(null)
  const gestureHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /* 卸载时清理手势提示定时器（原来漏了，卸载后仍可能 setState） */
  useEffect(() => {
    return () => {
      if (gestureHintTimer.current) clearTimeout(gestureHintTimer.current)
    }
  }, [])

  const showGestureHint = (text: string, value: number): void => {
    setGestureHint({ text, value })
    if (gestureHintTimer.current) clearTimeout(gestureHintTimer.current)
    gestureHintTimer.current = setTimeout(() => setGestureHint(null), 700)
  }

  const handleTouchStart = (e: React.TouchEvent): void => {
    const t = e.touches[0]
    if (!t) return
    const video = videoRef.current
    touchStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      t: video?.currentTime ?? 0,
      startTime: Date.now(),
      startVolume: video?.volume ?? volume
    }
  }

  const handleTouchMove = (e: React.TouchEvent): void => {
    const start = touchStartRef.current
    const t = e.touches[0]
    const video = videoRef.current
    if (!start || !t || !video) return

    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return

    // 判断手势方向（以横向位移为主，避免误触发）
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 20) {
      // 横向滑动：调整进度
      const ratio = dx / rect.width
      const newTime = Math.min(Math.max(0, start.t + ratio * (video.duration || 0)), video.duration || 0)
      showGestureHint('进度', newTime / (video.duration || 1))
      video.currentTime = newTime
    } else if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 20) {
      // 纵向滑动：左侧亮度，右侧音量
      const isLeft = start.x < rect.left + rect.width / 2
      const delta = -dy / rect.height
      if (isLeft) {
        const b = Math.min(Math.max(0.1, brightness + delta), 1)
        setBrightness(b)
        showGestureHint('亮度', b)
      } else {
        const v = Math.min(Math.max(0, start.startVolume + delta), 1)
        video.volume = v
        setVolume(v)
        setMuted(v === 0)
        showGestureHint('音量', v)
      }
    }
  }

  const handleTouchEnd = (): void => {
    touchStartRef.current = null
  }

  /** 应用亮度到视频容器 */
  const playerStyle: React.CSSProperties = {
    filter: brightness < 1 ? `brightness(${brightness})` : undefined
  }

  // 切换视频 / 清晰度后重置控制条状态：
  // 让按钮行先出现 2.5s（用户需要看到操作），随后必定收起。
  // 不依赖 paused 判断 —— 新视频加载中 paused 通常是 true，
  // 会导致定时器里判断失败而永不隐藏。
  useEffect(() => {
    setShowControls(true)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setShowControls(false), 2500)
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [videoBvid, currentQuality])

  const changeRate = (r: number): void => {
    const video = videoRef.current
    if (!video) return
    video.playbackRate = r
    // 双元素架构：音频必须同步倍速，否则音视频速度不一致，
    // 同步逻辑会反复拉扯 audio.currentTime，表现为卡顿/断续。
    if (audioRef.current) audioRef.current.playbackRate = r
    setRate(r)
    setShowRateMenu(false)
    // 记住倍速，下一个视频/下一集沿用（写入有 250ms 防抖合并）
    void updateSettings({ defaultRate: r })
  }

  const sendDanmaku = (): void => {
    const text = danmakuText.trim()
    if (!text) return
    const video = videoRef.current
    const time = video?.currentTime ?? progress
    // 先本地回显，再尝试真正发送到 B 站
    engineRef.current?.sendLocal(text)
    setDanmakuText('')
    setShowDanmakuInput(false)
    if (!videoBvid || !videoCid) return
    void (async () => {
      try {
        const res = await window.bili.sendDanmaku({
          cid: videoCid,
          bvid: videoBvid,
          text,
          time,
          fontSize: 25,
          mode: 1
        })
        if (res.ok) toast('弹幕已发送', 'success')
        else toast('弹幕发送失败：' + res.error, 'error')
      } catch (err) {
        toast('弹幕发送失败：' + (err as Error).message, 'error')
      }
    })()
  }

  const progressPct = duration > 0 ? (progress / duration) * 100 : 0
  const bufferedPct = duration > 0 ? (buffered / duration) * 100 : 0

  /** 重新载入视频源（用于播放失败后重试） */
  const reloadVideo = (): void => {
    const video = videoRef.current
    if (!video) return
    setMediaError(false)
    setErrorDetail('')
    // 保留当前进度重试，而不是从头开始
    if (video.currentTime > 1) resumeTimeRef.current = video.currentTime
    setSrcIdx(0)
    video.load()
    // 立即尝试恢复播放（不等 canplay，避免用户以为没反应）
    void video.play().catch(() => {})
    // 音频也要一起重载，否则会出现「有画面没声音」
    const a = audioRef.current
    if (a) {
      try {
        a.load()
        if (resumeTimeRef.current > 0) a.currentTime = resumeTimeRef.current
        void a.play().catch(() => {})
      } catch {
        /* 忽略 */
      }
    }
  }

  return (
    <div
      ref={containerRef}
      className={`${styles.player} ${fill ? styles.playerFill : ''} ${showControls ? '' : styles.hideCursor}`}
      onMouseMove={handleMouseMove}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      style={playerStyle}
    >
      {/* 键盘调节音量的轻量提示（右下角小条，不遮挡画面） */}
      {volumeHint !== null && (
        <div className={styles.volumeHint}>
          <span className={styles.volumeHintIcon}>
            {volumeHint === 0 ? '🔇' : volumeHint > 0.5 ? '🔊' : '🔉'}
          </span>
          <div className={styles.volumeHintBar}>
            <div className={styles.volumeHintFill} style={{ width: `${Math.round(volumeHint * 100)}%` }} />
          </div>
          <span className={styles.volumeHintPct}>{Math.round(volumeHint * 100)}%</span>
        </div>
      )}

      {/* 移动端手势提示 */}
      {gestureHint && (
        <div className={styles.gestureHint}>
          <span className={styles.gestureIcon}>
            {gestureHint.text === '亮度' ? '☀️' : gestureHint.text === '音量' ? '🔊' : '⏱'}
          </span>
          <span className={styles.gestureLabel}>{gestureHint.text}</span>
          <div className={styles.gestureBar}>
            <div className={styles.gestureBarFill} style={{ width: `${Math.round(gestureHint.value * 100)}%` }} />
          </div>
        </div>
      )}

      <video
        ref={videoRef}
        className="dd-player-video"
        src={videoSrc}
        poster={poster}
        // 注意：这里绝对不能加 autoPlay 属性。
        // 加了之后浏览器会在 src 就绪时立刻自动播放视频，完全绕过
        // startPlaybackTogether() 的音频门控，导致音频只能等 canplay 后
        // 再补播，表现为「先出画面、一百多毫秒后才出声」。
        // 播放时机统一由 videoSrc effect + startPlaybackTogether 控制。
        playsInline
        preload="auto"
        onClick={togglePlay}
        onDoubleClick={() => void toggleFullscreen()}
        onEnded={onEnded}
        onError={() => {
          /* 视频源加载失败处理。
           *
           * 之前直接 setSrcIdx 切备用源，但没保存进度 → 切源后从头开始播。
           * 而且如果备用源也失败，会一路把 srcIdx 加到尽头然后报错，
           * 期间用户看到的是黑屏/转圈。
           *
           * 现在：保存进度 → 记录错误详情 → 切备用源；
           * 全部源都失败才显示错误提示（并带上具体原因，方便判断是
           * 编码不支持、链接过期还是网络问题）。
           */
          const el = videoRef.current
          const code = el?.error?.code
          const msg = el?.error?.message ?? ''
          // 记录本次 error 处理时的换源代次，供延迟复查校验
          const gen = srcGenRef.current

          /* ---------- 区分「换源瞬间的伪 error」和「真实加载失败」----------
           * 换源瞬间浏览器会抛一次 MEDIA_ERR_SRC_NOT_SUPPORTED（code=4），
           * 但**真实失败也是 code=4**，两者不能只靠时间窗口区分。
           *
           * 实测两种情况的时序差异：
           *
           *   伪 error（换源正常）：
           *     +115ms video.error rs=0 ERR=4
           *     +118ms video.loadstart rs=0 ns=2   ← error 后立刻有新 loadstart
           *     +164ms video.canplay  rs=4          ← 200ms 内就绪
           *
           *   真实失败（当前源不可用）：
           *     +104ms video.loadstart rs=0 ns=2
           *     +283ms video.error rs=0 ns=3        ← error 后 networkState 停在 3
           *     （之后永久卡住，没有 canplay）
           *
           * 关键区别：**error 之后还会不会继续加载**。
           * 所以不能立刻 return，而是延迟 600ms 复查：
           * 若届时已 canplay / readyState≥2 → 伪 error，忽略；
           * 若仍停在 readyState=0 → 真实失败，正常走切备用源流程。
           */
          const isPseudoCandidate = Date.now() - srcChangedAtRef.current < 1500
          const handleFailure = (): void => {
            if (el && el.currentTime > 1) resumeTimeRef.current = el.currentTime
            console.warn('[video] 源加载失败', code, msg, 'idx=', srcIdx, '/', srcCandidates.length)
            if (srcIdx < srcCandidates.length - 1) {
              // 还有备用源，继续尝试
              setSrcIdx(srcIdx + 1)
            } else {
              // 所有源都失败
              setErrorDetail(
                code === 4
                  ? '该视频的编码格式当前无法播放（可能是 AV1/HEVC），请尝试切换清晰度'
                  : code === 3
                    ? '视频解码失败，可能是文件损坏'
                    : code === 2
                      ? '网络中断，视频加载失败'
                      : '视频加载失败，可能是链接已过期或网络异常'
              )
              setMediaError(true)
            }
          }

          if (isPseudoCandidate) {
            /* 延迟复查：换源瞬间的伪 error 会在几百毫秒内自愈。
             *
             * 实测：4K 视频的主源经常直接失败（error code=4，ns 停在 3），
             * 这种情况下**切备用源才是正确做法**（备用源通常 200ms 内就绪）。
             * 曾经尝试「先对同一源重试」，结果循环 4 次都不成功，
             * 反而把加载时间从 2s 拖到 3s —— 已回退。
             *
             * 所以这里只做一件事：给伪 error 600ms 自愈窗口，
             * 期间若出画面就忽略；否则照常切备用源。
             */
            setTimeout(() => {
              // 代次校验：换源后这个复查已失效，不能拿旧闭包操作新视频
              if (gen !== srcGenRef.current) return
              const v = videoRef.current
              if (!v) return
              // 已经恢复出画面 → 伪 error，忽略
              if (v.readyState >= 2 || !v.error) return
              // 仍在失败状态 → 走正常失败处理（切备用源 / 报错）
              handleFailure()
            }, 600)
            return
          }

          handleFailure()
        }}
        onLoadedData={() => {
          setMediaError(false)
          setErrorDetail('')
        }}
        // 注意：不要设置 crossOrigin，B 站 CDN 不返回 CORS 头，
        // 设置了会导致浏览器拒绝加载视频流。弹幕在独立 canvas 上绘制，无需读像素。
        style={{ opacity: videoSrc ? 1 : 0 }}
      />
      <audio ref={audioRef} src={audioSrc} preload="auto" />

      {/* 弹幕层 */}
      {danmakuEnabled && <canvas ref={canvasRef} className={styles.danmakuCanvas} />}

      {/* 快捷键帮助面板（按 ? 或 / 切换） */}
      {showShortcuts && (
        <div
          className={styles.shortcutsOverlay}
          onClick={() => setShowShortcuts(false)}
          role="dialog"
          aria-label="快捷键说明"
        >
          <div className={styles.shortcutsPanel} onClick={(e) => e.stopPropagation()}>
            <div className={styles.shortcutsHeader}>
              <span>快捷键</span>
              <button
                className={styles.shortcutsClose}
                onClick={() => setShowShortcuts(false)}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>
            <div className={styles.shortcutsGrid}>
              {[
                ['空格 / K', '播放 / 暂停'],
                ['← / →', '快退 / 快进 5 秒'],
                ['长按 ← / →', '临时加速播放'],
                ['↑ / ↓', '音量 + / -'],
                ['M', '静音切换'],
                ['F', '全屏切换'],
                ['P', '画中画'],
                ['D', '开关弹幕'],
                ['? / /', '显示本帮助']
              ].map(([key, desc]) => (
                <div key={key} className={styles.shortcutRow}>
                  <kbd className={styles.shortcutKey}>{key}</kbd>
                  <span className={styles.shortcutDesc}>{desc}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 字幕层 */}
      {subtitleCues.length > 0 && (
        <div className={styles.subtitleLayer}>
          {subtitleCues
            .filter((c) => progress >= c.from && progress <= c.to)
            .slice(-1)
            .map((c, i) => (
              <span key={i} className={styles.subtitleText}>
                {c.content}
              </span>
            ))}
        </div>
      )}

      {/* 缓冲指示 */}
      {waitingData && !mediaError && (
        <div className={styles.bufferingLayer}>
          <Spinner size={30} />
        </div>
      )}

      {/* 播放失败提示 */}
      {mediaError && (
        <div className={styles.mediaErrorLayer}>
          <div className={styles.mediaErrorIcon}>⚠️</div>
          <p className={styles.mediaErrorText}>
            {errorDetail || '视频加载失败，可能是编码不支持或链接已过期'}
          </p>
          <div className={styles.mediaErrorBtns}>
            <button className={styles.mediaErrorBtn} onClick={reloadVideo}>
              重试
            </button>
            {/* 编码不支持时，切低清晰度通常能解决（AV1/HEVC 换成 H.264） */}
            <button className={styles.mediaErrorBtn} onClick={() => setShowQualityMenu(true)}>
              切换清晰度
            </button>
          </div>
        </div>
      )}

      {/* 中央播放按钮
       *
       * 必须排除「缓冲中」的状态。
       *
       * 踩过的坑：条件只有 !playing，而视频卡顿等待数据时 playing 恰好
       * 是 false（还没真正开始播/缓冲暂停），于是大播放按钮和缓冲转圈
       * 同时显示，两个图标叠在画面中央，看起来像 UI 坏了。
       *
       * 缓冲时应该只显示转圈 —— 用户这时候点播放也没意义，
       * 而且转圈本身已经表达了「正在加载」。 */}
      {!playing && !waitingData && !mediaError && (
        <button className={styles.centerPlay} onClick={togglePlay}>
          <svg width="34" height="34" viewBox="0 0 24 24" fill="#fff">
            <path d="M8 5v14l11-7-11-7z" />
          </svg>
        </button>
      )}

      {/* ===== 控制区：进度条常驻 + 按钮行自动淡出 ===== */}
      <div
        className={`${styles.controls} ${showControls ? styles.controlsOpen : ''}`}
        /* 鼠标点击任意控件后立刻释放焦点。
           否则焦点会滞留在按钮上，之后按方向键/空格会被 Chromium 判定为
           键盘导航，在全屏按钮等位置画出 :focus-visible 焦点框；
           同时空格键还会「既点按钮又切播放」双重触发。 */
        onPointerUp={(e) => {
          if (e.pointerType !== 'mouse') return
          const el = e.target as HTMLElement | null
          const btn = el?.closest('button')
          if (btn) btn.blur()
        }}
      >
        {/* 进度条（常驻，始终可见） */}
        <div className={styles.progressRow}>
          <div
            className={styles.progressBar}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
              setHover({ ratio, x: e.clientX - rect.left })
            }}
            onMouseLeave={() => setHover(null)}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              draggingRef.current = true
              ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
              /* 按下时只预览，松手才真正 seek。
               * 这样「单击跳转」和「拖动」走同一条路径：
               * pointerdown 预览 → pointerup 提交，避免按下瞬间就 seek
               * 一次、松手再 seek 一次的重复动作。 */
              seekToRatio(e.clientX, e.currentTarget as HTMLElement, false)
            }}
            onPointerMove={(e) => {
              if (!draggingRef.current) return
              // 拖动中只更新预览，绝不写 media.currentTime
              seekToRatio(e.clientX, e.currentTarget as HTMLElement, false)
            }}
            onPointerUp={(e) => {
              draggingRef.current = false
              try {
                ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
              } catch {
                /* 忽略 */
              }
              // 松手时一次性提交（整个拖动过程只产生一次真实 seek）
              const t = pendingSeekRef.current
              pendingSeekRef.current = null
              if (t != null) commitSeek(t)
            }}
            onPointerCancel={() => {
              draggingRef.current = false
              pendingSeekRef.current = null
            }}
          >
            <div className={styles.bufferedTrack} style={{ width: `${bufferedPct}%` }} />
            <div className={styles.playedTrack} style={{ width: `${progressPct}%` }}>
              <span className={styles.thumb} />
            </div>
            {hover && hoverPreview && (
              <div
                className={styles.hoverPreview}
                style={{ left: `clamp(0px, ${hover.x}px, calc(100% - 4px))` }}
              >
                {hoverPreview.style ? (
                  <div className={styles.hoverThumb} style={hoverPreview.style} />
                ) : hoverPreview.noCoverage ? (
                  /* 该位置没有缩略图（B 站接口只提供了前半段的图）。
                   * 显示一句说明，而不是留个黑框让人以为坏了。 */
                  <div className={styles.hoverNoThumb}>此段无预览</div>
                ) : null}
                <span className={styles.hoverTime}>{formatDuration(hoverPreview.time)}</span>
              </div>
            )}
          </div>
        </div>

        {/* 按钮行：会随空闲自动淡出 */}
        <div className={styles.buttonRow}>
          <div className={styles.leftGroup}>
            <button className={styles.ctrlBtn} onClick={togglePlay} title={playing ? '暂停 (空格)' : '播放 (空格)'}>
              {playing ? (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              ) : (
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M8 5v14l11-7-11-7z" />
                </svg>
              )}
            </button>

            <span className={styles.timeLabel}>
              {formatDuration(progress)} / {formatDuration(duration)}
            </span>

            {/* 音量 */}
            <div className={styles.volumeWrap}>
              <button
                className={styles.ctrlBtn}
                onClick={() => {
                  if (videoRef.current) {
                    const next = !muted
                    videoRef.current.muted = next
                    // 显式记录用户意图：之后换源不再自动取消静音
                    userMutedRef.current = next
                    /* 静音状态同样不写回 settings。
                     * 理由和音量一致：这是当前会话的临时状态，
                     * 不该反向改掉用户在设置里配置的默认值。 */
                    setMuted(next)
                  }
                }}
                title="静音 (m)"
              >
                {muted || volume === 0 ? '🔇' : volume > 0.5 ? '🔊' : '🔉'}
              </button>
              <input
                className={styles.volumeSlider}
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={muted ? 0 : volume}
                /* 用 onInput 而不是 onChange：
                 * <input type="range"> 的 onChange 在 Chromium 里等价于
                 * input 事件，两者都能在拖动中触发；但显式写 onInput
                 * 能保证「拖动过程中」音量实时跟随，不依赖 React 的
                 * 事件归一化行为。 */
                onInput={(e) => {
                  const v = Number((e.target as HTMLInputElement).value)
                  if (videoRef.current) {
                    videoRef.current.volume = v
                    videoRef.current.muted = v === 0
                    // 显式记录用户意图：拖到 0 视为主动静音，否则视为主动开声
                    userMutedRef.current = v === 0
                  }
                  if (audioRef.current) {
                    audioRef.current.volume = v
                    audioRef.current.muted = v === 0
                  }
                  setVolume(v)
                  setMuted(v === 0)
                  volumeRef.current = v
                  /* ---------- 不要在这里写 updateSettings ----------
                   *
                   * 原实现把每次音量变化都写回 settings.defaultVolume，
                   * 于是「在某个视频里把音量调到 30%」会永久改掉
                   * 设置里的默认音量 —— 用户下次开新视频、甚至只是
                   * 去设置页看一眼，都发现默认值被改过了。
                   *
                   * 音量是「当前播放会话」的属性，不该反向污染全局默认。
                   * 想改默认值应该去设置页显式修改。
                   *
                   * 同一问题也存在于键盘 ↑↓ 调音量的分支，那里一并去掉。 */
                }}
                onChange={() => {
                  /* 空实现：实际处理在 onInput，这里只是为了
                   * 让 React 不把 range 当作受控组件报警。 */
                }}
                title={`音量 ${Math.round((muted ? 0 : volume) * 100)}%`}
              />
            </div>
          </div>

          <div className={styles.rightGroup}>
            {/* 快捷键帮助入口：让用户能发现已有快捷键 */}
            <button
              className={styles.ctrlBtn}
              onClick={() => setShowShortcuts(true)}
              title="快捷键说明 (?)"
              aria-label="快捷键说明"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <rect x="2" y="6" width="20" height="12" rx="2" />
                <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
              </svg>
            </button>

            {/* Hi-Res 无损音轨开关（仅当视频提供 FLAC 时显示） */}
            {playInfo.hiRes && onToggleHiRes && (
              <button
                className={`${styles.ctrlBtn} ${styles.textBtn} ${preferHiRes ? styles.hiResOn : ''}`}
                onClick={onToggleHiRes}
                title={
                  preferHiRes
                    ? `Hi-Res 无损音轨已开启（${playInfo.hiRes.sampleRate ? Math.round(playInfo.hiRes.sampleRate / 1000) + 'kHz' : 'FLAC'}）`
                    : '切换到 Hi-Res 无损音轨'
                }
              >
                Hi-Res
              </button>
            )}

            {/* 弹幕输入 */}
            <button
              className={`${styles.ctrlBtn} ${styles.textBtn}`}
              onClick={() => setShowDanmakuInput((v) => !v)}
              title="发送弹幕 (d)"
            >
              弹幕
            </button>

            {/* 倍速 */}
            <div className={styles.menuWrap}>
              <button
                className={`${styles.ctrlBtn} ${styles.textBtn}`}
                onClick={() => {
                  setShowRateMenu((v) => !v)
                  setShowQualityMenu(false)
                }}
              >
                {rate === 1 ? '倍速' : `${rate}x`}
              </button>
              {showRateMenu && (
                <div className={styles.menu}>
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <button
                      key={r}
                      className={`${styles.menuItem} ${r === rate ? styles.menuItemActive : ''}`}
                      onClick={() => changeRate(r)}
                    >
                      {r}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 清晰度 */}
            {qualities.length > 0 && (
              <div className={styles.menuWrap}>
                <button
                  className={`${styles.ctrlBtn} ${styles.textBtn}`}
                  onClick={() => {
                    setShowQualityMenu((v) => !v)
                    setShowRateMenu(false)
                  }}
                >
                  {qualities.find((q) => q.quality === currentQuality)?.label ?? '清晰度'}
                </button>
                {showQualityMenu && (
                  <div className={`${styles.menu} ${styles.menuUp}`}>
                    {qualities.map((q) => (
                      <button
                        key={q.quality}
                        className={`${styles.menuItem} ${q.quality === currentQuality ? styles.menuItemActive : ''}`}
                        onClick={() => {
                          onQualityChange?.(q.quality)
                          setShowQualityMenu(false)
                        }}
                        title={q.needVip ? `${q.label}（需要大会员）` : q.label}
                      >
                        {q.label}
                        {/* 大会员画质角标：点击前就让用户知道需要会员，
                            而不是点了之后才发现被静默降级 */}
                        {q.needVip && <em className={styles.vipTag}>大会员</em>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 画中画：切出去干别的时画面缩到角落继续放。
                不支持的环境（罕见）直接不渲染按钮，而不是渲染出来点了没反应。 */}
            {pipSupported && (
              <button
                className={`${styles.ctrlBtn} ${inPip ? styles.ctrlBtnActive : ''}`}
                onClick={() => void togglePip()}
                title={inPip ? '退出画中画' : '画中画 (p)'}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="4" width="18" height="14" rx="2" />
                  <rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )}

            <button
              className={styles.ctrlBtn}
              onClick={() => (onCustomFullscreen ? onCustomFullscreen() : void toggleFullscreen())}
              title="全屏 (f)"
              style={hideFullscreen ? { display: 'none' } : undefined}
            >
              {fullscreen ? (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M8 3v5H3M16 3v5h5M8 21v-5H3M16 21v-5h5" />
                </svg>
              ) : (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 8V3h5M21 8V3h-5M3 16v5h5M21 16v5h-5" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* 弹幕输入框 */}
      {showDanmakuInput && (
        <div className={styles.danmakuInputWrap}>
          <input
            autoFocus
            className={styles.danmakuInput}
            value={danmakuText}
            onChange={(e) => setDanmakuText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') sendDanmaku()
              if (e.key === 'Escape') setShowDanmakuInput(false)
            }}
            placeholder="发个大神弹幕护体…（回车发送，仅本地显示）"
            maxLength={100}
          />
          <button className={styles.sendBtn} onClick={sendDanmaku}>
            发送
          </button>
        </div>
      )}
    </div>
  )
}
