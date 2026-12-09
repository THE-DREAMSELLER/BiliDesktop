/**
 * 弹幕引擎：Canvas 渲染，支持滚动/顶部/底部三种模式。
 *
 * 设计要点：
 *  - 滚动弹幕按"轨道"分配，保证同一轨道不重叠；
 *  - 顶部/底部弹幕各自占用轨道，短时停留；
 *  - 随视频 currentTime 计算显示，支持拖动/倍速；
 *  - 透明度、字号、颜色均可调。
 */
import type { DanmakuItem } from '../../../shared/types'

interface Comment {
  text: string
  time: number
  mode: number
  color: string
  size: number
  /** 宽度缓存 */
  width: number
}

/* ---------- 活跃弹幕状态 ---------- */
interface ActiveComment {
  comment: Comment
  /** 开始出现的时间（视频时间） */
  startTime: number
  /** 屏幕上的 y 坐标 */
  y: number
  /** 滚动弹幕的 x（动态） */
  x: number
  /** 已占用轨道索引 */
  lane: number
  /** 顶部/底部弹幕 */
  fixed: boolean
  /** 滚动弹幕速度（像素/毫秒） */
  pxPerMs?: number
}

const FONT_FAMILY = '"Microsoft YaHei", "PingFang SC", sans-serif'
const ROLL_SPEED = 0.28 // 像素/毫秒，依据画面宽度调整

export class DanmakuEngine {
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private comments: Comment[] = []
  private active: ActiveComment[] = []
  private lanes: number[] = []
  /** 每条轨道最后一个弹幕的"尾部到达右边界时间" */
  private laneFreeAt: number[] = []
  private lastTime = 0
  private lastFrame = 0
  private rafId = 0
  private dpr = 1

  /**
   * 缓存的 <video> 引用。
   *
   * 之前渲染循环每帧都执行 document.querySelector('video.dd-player-video')，
   * 60fps 下就是每秒 60 次 DOM 查询，纯浪费（这个元素在生命周期内不会变）。
   * 由 Player 通过 attachVideo() 注入，或用 findVideo() 惰性查找一次后缓存。
   */
  private videoEl: HTMLVideoElement | null = null

  /**
   * 弹幕下发游标。
   *
   * comments 已按时间升序排列，但原来的 tick() 每帧都从下标 0 开始线性扫描，
   * 只靠 `cMs > timeMs + 300` 才 break。播到第 60 分钟、有 1.6 万条弹幕时，
   * 每帧仍要迭代 1.6 万次（还有 active.some() 的嵌套比较）。
   * 用游标记住上次处理到的位置，正常情况下每帧只需检查新增的几条。
   */
  private cursor = 0

  /**
   * 文字宽度缓存：(text + size) → 像素宽度。
   *
   * load() 里对每条弹幕调用一次 ctx.measureText()，上万条就是上万次
   * 文字测量。同一视频反复 load（换透明度/区域等）会重复测量。
   */
  private widthCache = new Map<string, number>()

  /** 循环是否在跑（用于 visibilitychange 暂停/恢复） */
  private running = false

  /** 配置 */
  opacity = 0.9
  fontSizeScale = 1
  displayArea = 0.75
  speed = 1

  setCanvas(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas
    this.ctx = canvas ? canvas.getContext('2d') : null
    if (canvas) this.resize()
  }

  /**
   * 注入 <video> 元素引用，避免渲染循环每帧 querySelector。
   * Player 挂载后调用一次即可。
   */
  attachVideo(video: HTMLVideoElement | null): void {
    this.videoEl = video
  }

  /** 惰性获取 video（attachVideo 未调用时的兜底，只查一次并缓存） */
  private findVideo(): HTMLVideoElement | null {
    if (this.videoEl && this.videoEl.isConnected) return this.videoEl
    this.videoEl = document.querySelector<HTMLVideoElement>('video.dd-player-video')
    return this.videoEl
  }

  resize(): void {
    const canvas = this.canvas
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    this.dpr = window.devicePixelRatio || 1
    canvas.width = Math.floor(rect.width * this.dpr)
    canvas.height = Math.floor(rect.height * this.dpr)
    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    }
    this.resetLanes()
  }

  /** 载入弹幕列表 */
  load(items: DanmakuItem[]): void {
    const ctx = this.ctx
    if (!ctx) return
    /* 文字宽度按 (text, size) 缓存：
     * 同一视频重复 load（换不透明度/区域/速度等）时不必重新 measureText，
     * 上万条弹幕的全量测量是设置页拖动滑块卡顿的根因之一。 */
    const cache = this.widthCache
    this.comments = items
      .filter((d) => d.text && d.text.length < 120)
      .map((d) => {
        const size = Math.round(d.size * this.fontSizeScale)
        const key = `${size}|${d.text}`
        let width = cache.get(key)
        if (width === undefined) {
          ctx.font = `bold ${size}px ${FONT_FAMILY}`
          width = ctx.measureText(d.text).width
          cache.set(key, width)
        }
        return {
          text: d.text,
          time: d.time,
          mode: d.mode,
          color: `#${d.color.toString(16).padStart(6, '0')}`,
          size,
          width
        }
      })
      .sort((a, b) => a.time - b.time)
    this.active = []
    this.cursor = 0
    this.resetLanes()
  }

  clear(): void {
    this.comments = []
    this.active = []
    this.resetLanes()
    this.render(0)
  }

  private resetLanes(): void {
    const h = this.canvas ? this.canvas.clientHeight : 0
    const laneCount = Math.max(1, Math.floor((h * this.displayArea) / 32))
    this.lanes = new Array(laneCount).fill(0)
    this.laneFreeAt = new Array(laneCount).fill(-1)
  }

  /**
   * 二分查找第一个 time*1000 >= targetMs 的下标。
   * 用于时间跳变（seek）后快速重定位游标，避免从 0 线性扫描。
   */
  private lowerBound(targetMs: number): number {
    const list = this.comments
    let lo = 0
    let hi = list.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].time * 1000 < targetMs) lo = mid + 1
      else hi = mid
    }
    return lo
  }

  /**
   * 计算当前应显示的内容并绘制。
   * @param timeSec 视频当前时间（秒）
   * @param deltaMs 距上一帧的毫秒数
   */
  tick(timeSec: number, deltaMs: number): void {
    const ctx = this.ctx
    const canvas = this.canvas
    if (!ctx || !canvas) return

    const timeMs = timeSec * 1000
    const w = canvas.clientWidth
    const h = canvas.clientHeight

    // 时间跳变（拖动进度条）：清空重来
    if (Math.abs(timeMs - this.lastTime) > 1500) {
      this.active = []
      this.resetLanes()
      /* 跳变后游标失效（可能前进也可能后退），必须二分重定位，
       * 否则后退到开头时游标停在很后面，前面的弹幕再也不会出现。 */
      this.cursor = this.lowerBound(timeMs - 2500)
    }

    /* 用游标代替「每帧从 0 全量扫描」。
     *
     * 原来：for (const c of this.comments) —— 1.6 万条弹幕时每帧迭代 1.6 万次。
     * 现在：从上次处理到的位置开始，正常播放时每帧只前进几条。
     *
     * 判定条件与旧逻辑保持一致（只取 [timeMs-2500, timeMs+300] 窗口），
     * 但用 while 显式推进游标，避免重复 spawn。 */
    const comments = this.comments
    while (this.cursor < comments.length) {
      const c = comments[this.cursor]
      const cMs = c.time * 1000
      // 超出当前时间窗上界：停在这里，等时间推进后再处理
      if (cMs > timeMs + 300) break
      // 太旧（例如刚 seek 完）：跳过但游标前进，避免反复检查
      if (cMs < timeMs - 2500) {
        this.cursor++
        continue
      }
      // 已经显示中的不重复添加
      if (this.active.some((a) => a.comment === c)) {
        this.cursor++
        continue
      }
      if (cMs >= timeMs - 150) this.spawn(c, timeMs, w)
      this.cursor++
    }

    this.lastTime = timeMs

    // ---- 更新位置 ----
    const dt = deltaMs * this.speed
    const active = this.active
    for (let i = active.length - 1; i >= 0; i--) {
      const a = active[i]
      if (a.fixed) {
        // 顶部/底部弹幕停留 4 秒
        if (timeMs - a.startTime > 4000) active.splice(i, 1)
      } else {
        a.x -= (a.pxPerMs ?? ROLL_SPEED) * dt
        if (a.x + a.comment.width < 0) {
          active.splice(i, 1)
        }
      }
    }

    // ---- 绘制 ----
    ctx.clearRect(0, 0, w, h)
    ctx.globalAlpha = this.opacity
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'

    for (const a of active) {
      const c = a.comment
      ctx.font = `bold ${c.size}px ${FONT_FAMILY}`
      const x = a.fixed ? (w - c.width) / 2 : a.x
      // 描边提升可读性
      ctx.lineWidth = 3
      ctx.strokeStyle = 'rgba(0,0,0,0.75)'
      ctx.strokeText(c.text, x, a.y)
      ctx.fillStyle = c.color
      ctx.fillText(c.text, x, a.y)
    }
    ctx.globalAlpha = 1
  }

  /** 创建一条活跃弹幕 */
  private spawn(c: Comment, timeMs: number, viewWidth: number): void {
    const h = this.canvas ? this.canvas.clientHeight : 0
    const laneHeight = 32
    const maxLanes = this.lanes.length

    if (c.mode === 5) {
      // 顶部弹幕
      const lane = this.findFreeLane(timeMs, true)
      if (lane < 0) return
      this.active.push({
        comment: c,
        startTime: timeMs,
        y: lane * laneHeight + 6,
        x: 0,
        lane,
        fixed: true
      })
      this.laneFreeAt[lane] = timeMs + 4000
      return
    }

    if (c.mode === 4) {
      // 底部弹幕
      const lane = this.findFreeLane(timeMs, true, true)
      if (lane < 0) return
      this.active.push({
        comment: c,
        startTime: timeMs,
        y: h * this.displayArea - (lane + 1) * laneHeight - 6,
        x: 0,
        lane,
        fixed: true
      })
      this.laneFreeAt[lane] = timeMs + 4000
      return
    }

    // 滚动弹幕：速度按"画面宽度 + 弹幕宽度"在固定时长内走完计算，
    // 起点 x 为画面右侧外沿，与 tick 中统一的 ROLL_SPEED 解耦为按条速度。
    let lane = -1
    for (let i = 0; i < maxLanes; i++) {
      // 上一条的尾部必须已经进入画面
      if (this.laneFreeAt[i] <= timeMs) {
        lane = i
        break
      }
    }
    if (lane < 0) return

    const travel = viewWidth + c.width
    // 每条弹幕的移动速度（像素/毫秒），保证约 9 秒完整穿过画面
    const pxPerMs = travel / (9000 / this.speed)

    // 该轨道被占用的时间：等本条的尾部完全进入画面（x 走到 0）后再接下一条
    this.laneFreeAt[lane] = timeMs + (c.width / pxPerMs) * 1.0 + 150

    this.active.push({
      comment: c,
      startTime: timeMs,
      y: lane * laneHeight + 6,
      x: viewWidth,
      lane,
      fixed: false,
      pxPerMs
    })
  }

  private findFreeLane(timeMs: number, fixed: boolean, bottom = false): number {
    void fixed
    const n = this.lanes.length
    if (n === 0) return -1
    for (let i = 0; i < n; i++) {
      const idx = bottom ? n - 1 - i : i
      if (this.laneFreeAt[idx] <= timeMs) return idx
    }
    return -1
  }

  /** 进入渲染循环 */
  start(): void {
    cancelAnimationFrame(this.rafId)
    this.running = true
    let prev = performance.now()
    /* 暂停/隐藏状态标记：用于跳过重绘。
     * 主进程设置了 backgroundThrottling: false（为了后台继续播音频），
     * 所以窗口最小化后 Chromium 不会自动节流 rAF —— 这个循环会继续以
     * 60fps 跑。原来即使 paused 也照常 clearRect + 重绘全部弹幕，
     * 最小化到托盘后风扇狂转、耗电明显，就是这里导致的。 */
    let lastPaused = false
    const loop = (now: number): void => {
      if (!this.running) return
      const delta = Math.min(100, now - prev)
      prev = now
      const video = this.findVideo()
      const t = video?.currentTime ?? this.lastTime / 1000
      // 视频暂停 / 页面隐藏时不让弹幕继续滚动
      const paused = !video || video.paused || video.ended || document.hidden
      if (paused) {
        /* 暂停时只处理「状态切换的第一帧」（把画面刷成暂停态），
         * 之后完全跳过 tick，不 clearRect、不扫描、不重绘。
         * rAF 继续挂着是为了能在恢复播放时立刻接上。 */
        if (!lastPaused) this.tick(t, 0)
        lastPaused = true
        this.rafId = requestAnimationFrame(loop)
        return
      }
      lastPaused = false
      this.tick(t, delta)
      this.rafId = requestAnimationFrame(loop)
    }
    this.rafId = requestAnimationFrame(loop)
    this.lastFrame = performance.now()
  }

  stop(): void {
    this.running = false
    cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.clear()
  }

  /** 发送本地弹幕（立即从右侧滚入，不写入服务器） */
  sendLocal(text: string): void {
    const ctx = this.ctx
    if (!ctx) return
    const size = Math.round(25 * this.fontSizeScale)
    ctx.font = `bold ${size}px ${FONT_FAMILY}`
    const width = ctx.measureText(text).width
    const viewWidth = this.canvas?.clientWidth ?? 800
    const travel = viewWidth + width
    const pxPerMs = travel / (9000 / this.speed)

    // 找到最早可用的轨道
    let lane = 0
    let best = Infinity
    for (let i = 0; i < this.laneFreeAt.length; i++) {
      if (this.laneFreeAt[i] < best) {
        best = this.laneFreeAt[i]
        lane = i
      }
    }

    this.active.push({
      comment: { text, time: 0, mode: 1, color: '#ffffff', size, width },
      startTime: this.lastTime,
      y: lane * 32 + 6,
      x: viewWidth,
      lane,
      fixed: false,
      pxPerMs
    })
    this.laneFreeAt[lane] = this.lastTime + (width / pxPerMs) + 150
  }

  /** 供调试：当前活跃数量 */
  get activeCount(): number {
    return this.active.length
  }

  private render(time: number): void {
    void time
    const ctx = this.ctx
    const canvas = this.canvas
    if (ctx && canvas) ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight)
  }
}
