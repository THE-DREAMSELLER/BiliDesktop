/**
 * 直播播放器。
 *
 * 和点播的 Player 是两套东西：直播没有进度条/倍速/选集，但有画质切换、
 * 弹幕飘屏、全屏。所以没有复用 Player，而是单独写一个更轻的播放器 ——
 * 把点播那套 2700 行的逻辑套过来反而会带进一堆直播用不到的负担。
 *
 * 关键设计：
 *  - 弹幕画布叠在 <video> 上方（absolute），全屏时整个容器进全屏，
 *    画布跟着进去，弹幕自然就在全屏画面里飘
 *  - 控制栏鼠标静止 2.5 秒后淡出，和主流播放器一致
 *  - 画质切换重新拉流，但保持播放位置（直播是「跳到最新」）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
/* 只导入类型：`import type` 在编译后被完全擦除，不会把 hls.js 打进包里。
 * 运行时代码走下面的 loadHls() 动态导入。 */
import type HlsType from 'hls.js'
import { DanmakuEngine } from '../lib/danmaku'
import { registerMediaTarget, unregisterMediaTarget } from '../lib/mediaControl'
import type { LivePlayInfo } from '../../../shared/types'
import { LiveSubtitle } from './LiveSubtitle'
import type { LiveSubtitleCue } from '../../../shared/types'
import styles from './LivePlayer.module.css'

/* hls.js 约 500KB，而只有 `playInfo.type === 'hls'` 时才需要它 ——
 * B 站直播同时有 FLV 和 HLS 两种源。静态 import 会让所有进直播页的用户
 * 都先下载并解析这 500KB，哪怕看的是 FLV 流。
 *
 * 改成动态导入后，Webpack 会把它拆成独立 chunk，只在真正需要时加载。
 * 用一个模块级 Promise 缓存，避免切换直播间时重复加载。 */
let hlsPromise: Promise<typeof HlsType> | null = null

function loadHls(): Promise<typeof HlsType> {
  if (!hlsPromise) {
    hlsPromise = import('hls.js').then((m) => m.default)
  }
  return hlsPromise
}

export interface LivePlayerHandle {
  /** 推一条实时弹幕到画面上 */
  pushDanmaku: (text: string, color?: string, sizeScale?: number) => void
  /** 清空画面上的弹幕 */
  clearDanmaku: () => void
  /** 设置官方表情映射表（弹幕文本标记 → 图片 URL） */
  setEmotes: (map: Record<string, string> | null) => void
}

interface Props {
  playInfo: LivePlayInfo | null
  loading: boolean
  error: string
  danmakuEnabled: boolean
  /** 播放器实例方法（父组件通过 ref 推弹幕） */
  onReady?: (handle: LivePlayerHandle) => void
  onRetry?: () => void
  /** 切换画质 */
  onQualityChange?: (qn: number) => void
  qualitySwitching?: boolean
  /** 刷新直播流（重新拉地址 + 重新建连） */
  onRefresh?: () => void

  /* ---------- 弹幕设置（由父组件持有，和设置页共享） ---------- */
  /** 显示区域：屏高比例 0.25~1 */
  danmakuArea?: number
  danmakuFontScale?: number
  danmakuOpacity?: number
  onDanmakuEnabledChange?: (on: boolean) => void
  onDanmakuAreaChange?: (area: number) => void
  onDanmakuFontScaleChange?: (scale: number) => void
  onDanmakuOpacityChange?: (opacity: number) => void

  /* ---------- AI 字幕 ---------- */
  /** 字幕内容（空数组 = 无字幕） */
  subtitleCues?: LiveSubtitleCue[]
  /** 字幕是否显示 */
  subtitleVisible?: boolean
  /** 切换字幕显示 */
  onSubtitleToggle?: () => void
}

export function LivePlayer({
  playInfo,
  loading,
  error,
  danmakuEnabled,
  onReady,
  onRetry,
  onQualityChange,
  qualitySwitching,
  onRefresh,
  danmakuArea = 0.6,
  danmakuFontScale = 1,
  danmakuOpacity = 0.85,
  onDanmakuEnabledChange,
  onDanmakuAreaChange,
  onDanmakuFontScaleChange,
  onDanmakuOpacityChange,
  subtitleCues = [],
  subtitleVisible = false,
  onSubtitleToggle
}: Props): JSX.Element {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const hlsRef = useRef<HlsType | null>(null)
  const engineRef = useRef<DanmakuEngine | null>(null)

  const [playing, setPlaying] = useState(false)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(0.8)
  const [fullscreen, setFullscreen] = useState(false)
  const [showControls, setShowControls] = useState(true)
  const [showQuality, setShowQuality] = useState(false)
  const [showDanmakuMenu, setShowDanmakuMenu] = useState(false)
  const [waiting, setWaiting] = useState(false)

  /** 弹幕开关的即时值：设置项是受控的，但开关点击要立刻反馈 */
  const danmakuOn = danmakuEnabled

  const hideTimerRef = useRef<number | null>(null)
  const volumeRef = useRef(0.8)

  /* ================= 弹幕引擎 ================= */
  useEffect(() => {
    const engine = new DanmakuEngine()
    engine.live = true
    /* 直播弹幕透明度比点播略低。
     * 点播是「看视频顺便看弹幕」，直播常常是「看画面里的操作细节」，
     * 弹幕太实会挡住关键信息。0.85 既能看清又不压画面。 */
    engine.opacity = 0.85
    /* 弹幕只占画面上部 60%，下半部留干净 —— 直播画面下半部往往是
     * 技能栏/血条/聊天框，盖住反而碍事。 */
    engine.displayArea = 0.6
    engineRef.current = engine
    return () => {
      engine.stop()
      engineRef.current = null
    }
  }, [])

  /* 画布绑定 + 尺寸跟踪 */
  useEffect(() => {
    const engine = engineRef.current
    const canvas = canvasRef.current
    if (!engine || !canvas) return
    engine.setCanvas(canvas)
    const handleResize = (): void => engine.resize()
    window.addEventListener('resize', handleResize)
    requestAnimationFrame(() => engine.resize())
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => engine.resize())
      ro.observe(canvas)
    }
    return () => {
      window.removeEventListener('resize', handleResize)
      ro?.disconnect()
    }
  }, [])

  /* 弹幕开关 */
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    if (danmakuEnabled) engine.start()
    else {
      engine.stop()
      engine.clear()
    }
    return () => engine.stop()
  }, [danmakuEnabled])

  /* ---------- 弹幕显示参数实时生效 ----------
   *
   * 用户拖滑块时不该等下一次渲染才看到效果，也不该重建引擎
   * （重建会丢掉画面上正在飞的弹幕）。直接改引擎字段。 */
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.fontSizeScale = danmakuFontScale
    /* 字号变了，已在飞的弹幕宽度会变，清掉重排避免文字重叠 */
    engine.clear()
  }, [danmakuFontScale])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.opacity = danmakuOpacity
  }, [danmakuOpacity])

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    /* 显示区域直接用屏高比例（0.25~1）。
     * 全屏模式（>0.9）留一点底部余量，避免贴到控制栏。 */
    engine.displayArea = danmakuArea
    /* 改了显示区域要重排已有弹幕的轨道，否则旧弹幕还按老区域飞 */
    engine.resize()
  }, [danmakuArea])

  /* 向父组件暴露推弹幕的能力 */
  useEffect(() => {
    if (!onReady) return
    onReady({
      pushDanmaku: (text, color, sizeScale) => {
        engineRef.current?.pushLive(text, color ?? '#ffffff', { sizeScale })
      },
      clearDanmaku: () => engineRef.current?.clear(),
      setEmotes: (map) => engineRef.current?.setEmotes(map)
    })
  }, [onReady])

  /* ================= 拉流（FLV 直连 / HLS 走 hls.js）================= */
  useEffect(() => {
    const video = videoRef.current
    if (!video || !playInfo) return

    setWaiting(true)
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }

    /* 动态导入是异步的，而用户可能在这几百毫秒内切走直播间。
     * 用一个 cancelled 标志防止「已经切走了还把旧的流挂上去」。 */
    let cancelled = false

    const start = async (): Promise<void> => {
      if (playInfo.type === 'hls') {
        const Hls = await loadHls()
        if (cancelled) return

        if (Hls.isSupported()) {
          const hls = new Hls({
            // 直播场景：贴近直播边缘，减少延迟
            liveSyncDurationCount: 3,
            liveMaxLatencyDurationCount: 10,
            maxBufferLength: 30,
            enableWorker: true,
            lowLatencyMode: true
          })
          hlsRef.current = hls
          hls.loadSource(playInfo.url)
          hls.attachMedia(video)
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            void video.play().catch(() => {
              /* 自动播放被拦时静默，用户点一下播放即可 */
            })
          })
          hls.on(Hls.Events.ERROR, (_e, data) => {
            if (!data.fatal) return
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad()
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError()
          })
          return
        }
        /* 浏览器不支持 MSE：退回让 <video> 自己处理 */
      }

      if (cancelled) return
      video.src = playInfo.url
      void video.play().catch(() => {})
    }

    void start()

    return () => {
      cancelled = true
      if (hlsRef.current) {
        hlsRef.current.destroy()
        hlsRef.current = null
      }
    }
  }, [playInfo])

  /* 音量同步 */
  useEffect(() => {
    const v = videoRef.current
    if (!v) return
    v.volume = volume
    v.muted = muted
    volumeRef.current = volume
  }, [volume, muted])

  /* ================= 全屏 ================= */
  useEffect(() => {
    const handler = (): void => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  const toggleFullscreen = useCallback(async (): Promise<void> => {
    const el = wrapRef.current
    if (!el) return
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await el.requestFullscreen()
    } catch {
      /* 全屏被拒时忽略 */
    }
  }, [])

  const togglePlay = useCallback((): void => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }, [])

  /* ================= 媒体键 / 托盘控制 =================
   *
   * 和点播播放器共用同一个登记处，谁挂载谁接管。
   * 直播没有「上一集/下一集」，所以只登记 toggle。 */
  useEffect(() => {
    const target = { toggle: togglePlay }
    registerMediaTarget(target)
    return () => unregisterMediaTarget(target)
  }, [togglePlay])

  /* 主进程的媒体键事件 → 转发给 togglePlay */
  useEffect(() => {
    const offToggle = window.bili.window.onTogglePlay(() => togglePlay())
    /* 包一层：preload 的退订函数返回 ipcRenderer，
     * 直接 return 会被 React 当成 cleanup 返回值检查类型报错 */
    return () => {
      offToggle()
    }
  }, [togglePlay])

  /* ================= 控制栏自动隐藏 ================= */
  const bumpControls = useCallback((): void => {
    setShowControls(true)
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current)
    hideTimerRef.current = window.setTimeout(() => {
      // 画质菜单开着、或鼠标在控制栏上时不要隐藏
      setShowQuality((q) => {
        if (!q) setShowControls(false)
        return q
      })
    }, 2500)
  }, [])

  useEffect(() => {
    bumpControls()
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current)
    }
  }, [bumpControls])

  const qualities = playInfo?.qualityDesc ?? []
  const currentQn = qualities.find((q) => q.desc === playInfo?.quality)?.qn

  return (
    <div
      ref={wrapRef}
      className={`${styles.wrap} ${showControls ? '' : styles.hideCursor}`}
      onMouseMove={bumpControls}
      onMouseLeave={() => setShowControls(false)}
    >
      <video
        ref={videoRef}
        className={styles.video}
        playsInline
        autoPlay
        onClick={togglePlay}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onWaiting={() => setWaiting(true)}
        onPlaying={() => setWaiting(false)}
        onCanPlay={() => setWaiting(false)}
        onDoubleClick={() => void toggleFullscreen()}
      />

      {/* 弹幕画布：叠在视频上方，pointer-events: none 不挡点击 */}
      <canvas ref={canvasRef} className={styles.danmakuCanvas} />

      {/* AI 字幕层：底部居中，独立于弹幕画布 */}
      {subtitleCues.length > 0 && (
        <LiveSubtitle cues={subtitleCues} currentTime={null} visible={subtitleVisible} />
      )}

      {/* 加载 / 错误遮罩 */}
      {(loading || qualitySwitching) && (
        <div className={styles.overlay}>
          <div className={styles.spinner} />
          <p>{qualitySwitching ? '正在切换画质…' : '正在连接直播流…'}</p>
        </div>
      )}
      {!loading && !qualitySwitching && error && (
        <div className={styles.overlay}>
          <div className={styles.errIcon}>⚠️</div>
          <p>{error}</p>
          {onRetry && (
            <button className={styles.retryBtn} onClick={onRetry}>
              重试
            </button>
          )}
        </div>
      )}
      {!loading && !error && waiting && (
        <div className={styles.buffering}>
          <div className={styles.spinner} />
        </div>
      )}

      {/* 控制栏 */}
      <div className={`${styles.controls} ${showControls ? styles.controlsShow : ''}`}>
        <button className={styles.iconBtn} onClick={togglePlay} title={playing ? '暂停' : '播放'}>
          {playing ? (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>

        {/* 刷新直播流。
         * 直播卡住时（画面停住、缓冲转圈不停）最有效的处理就是重新拉流。
         * 放在暂停按钮旁边，符合用户「卡了就刷新」的直觉。 */}
        <button
          className={styles.iconBtn}
          onClick={() => onRefresh?.()}
          title="刷新直播流"
          aria-label="刷新直播流"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>

        <div className={styles.liveTag}>
          <span className={styles.liveDot} />
          直播中
        </div>

        <div className={styles.spacer} />

        {/* 音量 */}
        <div className={styles.volumeBox}>
          <button
            className={styles.iconBtn}
            onClick={() => setMuted((m) => !m)}
            title={muted ? '取消静音' : '静音'}
          >
            {muted || volume === 0 ? (
              <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3l3.5 3.5-1.5 1.5L15 13.5 11.5 17 10 15.5 13.5 12 10 8.5 11.5 7 15 10.5 18.5 7 20 8.5 16.5 12z" />
              </svg>
            ) : (
              <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                <path d="M3 9v6h4l5 5V4L7 9H3zm13 3a4 4 0 0 0-2-3.46v6.92A4 4 0 0 0 16 12zm-2-7.7v2.06a6 6 0 0 1 0 11.28v2.06a8 8 0 0 0 0-15.4z" />
              </svg>
            )}
          </button>
          <input
            type="range"
            className={styles.volumeSlider}
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = Number(e.target.value)
              setVolume(v)
              setMuted(v === 0)
            }}
          />
        </div>

        {/* 画质 */}
        {qualities.length > 0 && (
          <div className={styles.qualityBox}>
            <button
              className={styles.textBtn}
              onClick={() => setShowQuality((q) => !q)}
              onMouseEnter={() => bumpControls()}
            >
              {playInfo?.quality ?? '画质'}
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <path d="M7 10l5 5 5-5z" />
              </svg>
            </button>
            {showQuality && (
              <div className={styles.qualityMenu}>
                {qualities.map((q) => (
                  <button
                    key={q.qn}
                    className={`${styles.qualityItem} ${q.qn === currentQn ? styles.qualityActive : ''}`}
                    onClick={() => {
                      setShowQuality(false)
                      onQualityChange?.(q.qn)
                    }}
                  >
                    {q.desc}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ---------- 弹幕设置 ----------
         * 直播间最常用的几个调节项放这里：开关、显示区域、字体大小、透明度。
         * 之前只能去设置页改，看直播时想临时关掉弹幕很不方便。 */}
        <div className={styles.qualityBox}>
          <button
            className={styles.textBtn}
            onClick={() => setShowDanmakuMenu((v) => !v)}
            onMouseEnter={() => bumpControls()}
            title="弹幕设置"
          >
            弹幕
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <path d="M7 10l5 5 5-5z" />
            </svg>
          </button>
          {showDanmakuMenu && (
            <div className={styles.danmakuMenu} onMouseLeave={() => bumpControls()}>
              <div className={styles.dmRow}>
                <span className={styles.dmLabel}>显示弹幕</span>
                <button
                  className={`${styles.dmSwitch} ${danmakuOn ? styles.dmSwitchOn : ''}`}
                  onClick={() => onDanmakuEnabledChange?.(!danmakuOn)}
                  role="switch"
                  aria-checked={danmakuOn}
                >
                  <span className={styles.dmSwitchDot} />
                </button>
              </div>

              <div className={styles.dmRow}>
                <span className={styles.dmLabel}>显示区域</span>
                <div className={styles.dmSeg}>
                  {([
                    [0.3, '顶部'],
                    [0.6, '半屏'],
                    [0.95, '全屏']
                  ] as const).map(([v, label]) => (
                    <button
                      key={v}
                      className={`${styles.dmSegBtn} ${Math.abs(danmakuArea - v) < 0.05 ? styles.dmSegBtnOn : ''}`}
                      onClick={() => onDanmakuAreaChange?.(v)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.dmRow}>
                <span className={styles.dmLabel}>字体大小</span>
                <input
                  className={styles.dmRange}
                  type="range"
                  min={0.7}
                  max={1.6}
                  step={0.1}
                  value={danmakuFontScale}
                  onChange={(e) => onDanmakuFontScaleChange?.(Number(e.target.value))}
                />
                <span className={styles.dmValue}>{danmakuFontScale.toFixed(1)}x</span>
              </div>

              <div className={styles.dmRow}>
                <span className={styles.dmLabel}>不透明度</span>
                <input
                  className={styles.dmRange}
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={danmakuOpacity}
                  onChange={(e) => onDanmakuOpacityChange?.(Number(e.target.value))}
                />
                <span className={styles.dmValue}>{Math.round(danmakuOpacity * 100)}%</span>
              </div>
            </div>
          )}
        </div>

        {/* ---------- AI 字幕开关 ----------
         * 只在「确实有字幕」时显示按钮，避免给用户一个点了没反应的入口。 */}
        {subtitleCues.length > 0 && (
          <button
            className={`${styles.textBtn} ${subtitleVisible ? styles.textBtnOn : ''}`}
            onClick={() => onSubtitleToggle?.()}
            title={subtitleVisible ? '关闭字幕' : '开启字幕'}
          >
            CC
          </button>
        )}

        <button className={styles.iconBtn} onClick={() => void toggleFullscreen()} title="全屏">
          {fullscreen ? (
            <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
              <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
            </svg>
          ) : (
            <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
              <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
            </svg>
          )}
        </button>
      </div>
    </div>
  )
}
