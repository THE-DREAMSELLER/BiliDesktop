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
import { type DanmakuSegment, splitDanmaku, getEmoteImage, EMOTE_SIZE_RATIO } from './emote'

interface Comment {
  text: string
  time: number
  mode: number
  color: string
  size: number
  /** 宽度缓存 */
  width: number
  /**
   * 图文混排片段。为空/未设置时走纯文本快速路径。
   *
   * 为什么缓存到 Comment 上而不是每帧重新 split：
   * 一条弹幕要飘 9 秒、重绘几百次，每次重新跑正则和查表纯属浪费。
   * 文本和表情映射在弹幕生命周期内不会变，算一次就够。
   */
  segments?: DanmakuSegment[]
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
   * 表情映射表（弹幕文本标记 → 官方表情图片 URL）。
   *
   * 为空时所有弹幕走纯文本路径，行为和以前完全一致 —— 表情功能
   * 是可选的增强，拿不到映射表也不该影响弹幕本身。
   */
  private emotes: Record<string, string> | null = null

  /** 设置表情映射表；传 null 关闭表情渲染 */
  setEmotes(map: Record<string, string> | null): void {
    this.emotes = map && Object.keys(map).length > 0 ? map : null
    /* 已有的弹幕片段是基于旧映射算的，清掉让它们重新计算。
     * 正在飞的弹幕不重建（视觉上会闪），反正几秒内就飘完了。 */
    this.widthCache.clear()
  }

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

  /**
   * 直播模式。
   *
   * 点播弹幕挂在视频时间轴上（按 d.time 排程），直播没有「时间轴」这个概念 ——
   * 弹幕是实时推过来的，收到就该立刻从右往左飘。所以直播模式下：
   *   - 不用 load() 排程，改用 pushLive() 直接塞进 active
   *   - tick() 里不扫描 comments、不做 seek 重置，只用真实时间推进
   *   - 不受 video.paused 影响（直播画面卡顿时弹幕也该继续走）
   */
  live = false

  /** 直播模式下的时钟（毫秒），由渲染循环按真实时间累加 */
  private liveClock = 0

  /** 上一次画布的 CSS 宽度，用于检测尺寸变化 */
  private lastWidth = 0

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
    const prevW = this.lastWidth
    this.dpr = window.devicePixelRatio || 1
    canvas.width = Math.floor(rect.width * this.dpr)
    canvas.height = Math.floor(rect.height * this.dpr)
    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    }
    this.lastWidth = rect.width

    /* 尺寸变化（进/出全屏、窗口拉伸）后必须清掉正在飞的弹幕。
     *
     * 原因：每条弹幕的 x 是「按旧宽度算的像素坐标」，轨道 y 也是按旧
     * 高度排的。宽度从 1051 变成 1707 后，旧弹幕的 x 仍停在 1000 左右，
     * 于是全部挤在屏幕右侧；y 也可能超出新的显示区域。
     * 表现就是「全屏后弹幕糊在右上角、互相重叠」。
     *
     * 直接清空比按比例重算更干净：旧弹幕本来就该在新布局下重新排。
     */
    if (prevW && Math.abs(prevW - rect.width) > 1) {
      this.active = []
      this.liveClock = 0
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
        /* 图文混排：含官方表情时按「文字 + 图片」算宽度。
         * 缓存 key 带上是否含表情的标记 —— 同一段文字在有/无表情映射时
         * 宽度不同，共用 key 会算出错误宽度导致重叠。 */
        const segments = this.emotes ? splitDanmaku(d.text, this.emotes) : null
        const hasEmote = !!(segments && segments.length > 1)
        const key = `${size}|${hasEmote ? 'e' : 't'}|${d.text}`
        let width = cache.get(key)
        if (width === undefined) {
          ctx.font = `bold ${size}px ${FONT_FAMILY}`
          width = hasEmote && segments ? this.measureSegments(segments, size) : ctx.measureText(d.text).width
          cache.set(key, width)
        }
        return {
          text: d.text,
          time: d.time,
          mode: d.mode,
          color: `#${d.color.toString(16).padStart(6, '0')}`,
          size,
          width,
          segments: hasEmote && segments ? segments : undefined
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

    /* 直播模式：没有时间轴，只按真实时间推进已存在的弹幕。
     * 不碰 comments / cursor / seek 重置那套排程逻辑。 */
    if (this.live) {
      this.liveClock += deltaMs
      this.tickLive(deltaMs)
      return
    }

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
      const x = a.fixed ? (w - c.width) / 2 : a.x
      this.paintActive(a, x)
    }
    ctx.globalAlpha = 1
  }

  /* ==================== 图文混排绘制 ==================== */

  /**
   * 测量一条弹幕的总宽度（文字 + 表情）。
   *
   * 表情按「字号 × EMOTE_SIZE_RATIO」的方形计算，和实际 drawImage 的
   * 尺寸保持一致 —— 否则会出现「测量时按文字算、绘制时插了图片」，
   * 导致轨道判断失效、弹幕互相重叠。
   */
  private measureSegments(segments: DanmakuSegment[], size: number): number {
    const ctx = this.ctx
    if (!ctx) return 0
    let total = 0
    const emoteSize = size * EMOTE_SIZE_RATIO
    for (const seg of segments) {
      if (seg.kind === 'text') {
        total += ctx.measureText(seg.value).width
      } else {
        total += emoteSize
      }
    }
    return total
  }

  /**
   * 绘制一条图文混排弹幕。
   *
   * 逐段推进 x 坐标：文字段用 strokeText+fillText，表情段用 drawImage。
   * 表情图没加载好时退回画文字标记（如「[狗头]」），保证任何时候
   * 弹幕内容都不丢失 —— 图加载完后下一帧自动变成图片。
   */
  private drawSegments(segments: DanmakuSegment[], x: number, y: number, size: number, color: string): void {
    const ctx = this.ctx
    if (!ctx) return
    const emoteSize = size * EMOTE_SIZE_RATIO
    /* 表情垂直居中：文字是 textBaseline='top' 从 y 开始画的，
     * 表情要在同一行里稍微下移一点，视觉上才和文字对齐。 */
    const emoteY = y + (size - emoteSize) / 2
    let cx = x

    for (const seg of segments) {
      if (seg.kind === 'text') {
        if (!seg.value) continue
        // 描边提升可读性（和纯文本路径一致）
        ctx.lineWidth = 3
        ctx.strokeStyle = 'rgba(0,0,0,0.75)'
        ctx.strokeText(seg.value, cx, y)
        ctx.fillStyle = color
        ctx.fillText(seg.value, cx, y)
        cx += ctx.measureText(seg.value).width
      } else {
        const img = getEmoteImage(seg.url)
        if (img) {
          ctx.drawImage(img, cx, emoteY, emoteSize, emoteSize)
        } else {
          /* 图还没加载好：先把表情标记当文字画出来占位。
           * 宽度也要按 emoteSize 预留，否则图片加载完后文字会跳位。 */
          ctx.font = `bold ${size}px ${FONT_FAMILY}`
          ctx.lineWidth = 3
          ctx.strokeStyle = 'rgba(0,0,0,0.75)'
          ctx.strokeText(seg.key, cx, y)
          ctx.fillStyle = color
          ctx.fillText(seg.key, cx, y)
        }
        cx += emoteSize
      }
    }
  }

  /** 绘制一条活跃弹幕：有表情走混排，没有走纯文本快速路径 */
  private paintActive(a: ActiveComment, x: number): void {
    const ctx = this.ctx
    if (!ctx) return
    const c = a.comment
    ctx.font = `bold ${c.size}px ${FONT_FAMILY}`

    if (c.segments && c.segments.length > 1) {
      this.drawSegments(c.segments, x, a.y, c.size, c.color)
      return
    }
    // 纯文本快速路径
    ctx.lineWidth = 3
    ctx.strokeStyle = 'rgba(0,0,0,0.75)'
    ctx.strokeText(c.text, x, a.y)
    ctx.fillStyle = c.color
    ctx.fillText(c.text, x, a.y)
  }

  /* ==================== 直播模式 ==================== */

  /**
   * 实时推入一条直播弹幕。
   *
   * 直播弹幕是「到达即显示」，不排程、不排队，收到就让它从右往左飘。
   * 轨道全满时直接丢弃（和 B 站行为一致）—— 宁可少显示几条，
   * 也不要为了塞进去而让画面糊成一片。
   *
   * @param text  弹幕文本
   * @param color 颜色（CSS 色值，如 #ffffff）
   * @param opts  可选：字号倍率等
   */
  pushLive(text: string, color = '#ffffff', opts?: { sizeScale?: number }): void {
    const ctx = this.ctx
    const canvas = this.canvas
    if (!ctx || !canvas || !text) return
    /* 过长的文本截断。
     * 直播弹幕里偶尔有整段小作文，一条就能横跨整个屏幕、
     * 把好几条轨道同时占住，视觉上非常堵。截到 45 字以内。 */
    const shown = text.length > 45 ? `${text.slice(0, 45)}…` : text

    /* 字号按画布宽度自适应。
     *
     * 点播播放器通常 1000px 以上宽度，25px 字号刚好；直播页右侧有
     * 弹幕栏，播放区可能只有 600 多像素，此时 25px 会显得过大。
     * 按宽度等比缩放，保证任何尺寸下弹幕与画面的比例都接近 B 站网页版。 */
    const viewWidth = canvas.clientWidth
    const viewHeight = canvas.clientHeight
    const baseScale = Math.min(1, Math.max(0.6, viewWidth / 1000))
    const size = Math.round(25 * this.fontSizeScale * baseScale * (opts?.sizeScale ?? 1))
    ctx.font = `bold ${size}px ${FONT_FAMILY}`

    /* 图文混排：含官方表情时按「文字 + 图片」算宽度。
     * 没有表情就走纯文本路径，measureText 一次搞定。 */
    const segments = this.emotes ? splitDanmaku(shown, this.emotes) : null
    const width =
      segments && segments.length > 1 ? this.measureSegments(segments, size) : ctx.measureText(shown).width

    /* 轨道几何在这里现算，而不是复用 resetLanes()。
     *
     * 原因：resetLanes 里的轨道高度是写死的 32px，而这里字号会随
     * 画布宽度缩放。字号变小后仍按 32px 排轨道，弹幕之间会空出很大
     * 间隙；字号变大则会重叠。统一用「字号 + 8px 行距」，
     * 保证任何缩放下行距都和文字匹配。 */
    const laneHeight = size + 8
    const laneCount = Math.max(1, Math.floor((viewHeight * this.displayArea) / laneHeight))

    /* 轨道占用表按需扩展/收缩，和当前几何保持一致 */
    while (this.laneFreeAt.length < laneCount) this.laneFreeAt.push(-1)
    if (this.laneFreeAt.length > laneCount) this.laneFreeAt.length = laneCount

    // 找最早可用的轨道
    let lane = 0
    let best = Infinity
    for (let i = 0; i < laneCount; i++) {
      if (this.laneFreeAt[i] < best) {
        best = this.laneFreeAt[i]
        lane = i
      }
    }
    /* 密度闸门。
     *
     * 热门直播间每秒几十条弹幕，如果来者不拒，十几条轨道会在 1 秒内
     * 全部占满，屏幕糊成一片、完全看不到直播画面。B 站网页版在密集
     * 时同样会丢弃，宁可少显示也不要糊屏。
     *
     * 阈值 2600ms：等这么久才有空轨道，说明当前密度已经饱和。
     */
    if (best > this.liveClock + 2600) return
    /* 同屏硬上限：按轨道数收口，最多占满一轮再加少量余量。
     * 用 laneCount 推导而不是写死 40 —— 小窗口下轨道本来就少，
     * 写死大数字会允许严重重叠。 */
    const maxActive = Math.max(8, laneCount * 2)
    if (this.active.length >= maxActive) return

    const travel = viewWidth + width
    const pxPerMs = travel / (9000 / this.speed)

    this.active.push({
      comment: { text: shown, time: 0, mode: 1, color, size, width, segments: segments ?? undefined },
      startTime: this.liveClock,
      y: lane * laneHeight + 6,
      x: viewWidth,
      lane,
      fixed: false,
      pxPerMs
    })
    this.laneFreeAt[lane] = this.liveClock + width / pxPerMs + 150
  }

  /** 直播模式的绘制：推进位置 + 画出来 */
  private tickLive(deltaMs: number): void {
    const ctx = this.ctx
    const canvas = this.canvas
    if (!ctx || !canvas) return

    const w = canvas.clientWidth
    const h = canvas.clientHeight
    const dt = deltaMs * this.speed

    const active = this.active
    for (let i = active.length - 1; i >= 0; i--) {
      const a = active[i]
      a.x -= (a.pxPerMs ?? ROLL_SPEED) * dt
      // 完全移出左侧就回收
      if (a.x + a.comment.width < 0) active.splice(i, 1)
    }

    ctx.clearRect(0, 0, w, h)
    ctx.globalAlpha = this.opacity
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    for (const a of active) {
      this.paintActive(a, a.x)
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
      /* 直播模式：不跟 video 的播放状态走。
       * 直播画面偶尔会卡缓冲，但弹幕不该跟着停 —— B 站网页版也是
       * 弹幕照常飘。只保留「页面隐藏时暂停」，省电。 */
      if (this.live) {
        if (document.hidden) {
          this.rafId = requestAnimationFrame(loop)
          return
        }
        this.tick(0, delta)
        this.rafId = requestAnimationFrame(loop)
        return
      }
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
