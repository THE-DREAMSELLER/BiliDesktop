/**
 * 直播字幕渲染层。
 *
 * 叠在直播画面底部，按当前播放时间显示对应字幕。
 *
 * 设计要点：
 *   - 字幕是**独立于弹幕画布**的 DOM 层：弹幕在 canvas 上飞，
 *     字幕要固定在底部居中，两者互不干扰。
 *   - 全屏时跟着容器一起进全屏（和弹幕画布同样处理）。
 *   - 只在「有字幕」时渲染，没有就不占位。
 */
import { useEffect, useMemo, useState } from 'react'
import type { LiveSubtitleCue } from '../../../shared/types'
import styles from './LiveSubtitle.module.css'

interface Props {
  /** 字幕列表（已按 from 排序） */
  cues: LiveSubtitleCue[]
  /** 当前播放时间（秒）；为 null 时用内部计时器 */
  currentTime: number | null
  /** 是否显示 */
  visible: boolean
  /** 字号缩放 */
  fontScale?: number
}

/** 二分查找当前时间对应的字幕 */
function findCue(cues: LiveSubtitleCue[], t: number): LiveSubtitleCue | null {
  if (cues.length === 0) return null
  let lo = 0
  let hi = cues.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (cues[mid].from <= t) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (ans < 0) return null
  const c = cues[ans]
  // 超过 to 一点仍显示（字幕往往比语音短，留 0.8s 缓冲）
  return t <= c.to + 0.8 ? c : null
}

export function LiveSubtitle({
  cues,
  currentTime,
  visible,
  fontScale = 1
}: Props): JSX.Element | null {
  /* 没有外部时间时用内部计时器。
   * 直播没有可靠的「内容时间轴」，所以字幕的 from/to 只能相对
   * 拉流开始时间算 —— 内部计时器从组件挂载开始计。 */
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (currentTime != null || !visible) return
    const start = Date.now()
    const timer = window.setInterval(() => {
      setTick((Date.now() - start) / 1000)
    }, 200)
    return () => window.clearInterval(timer)
  }, [currentTime, visible])

  const t = currentTime ?? tick
  const cue = useMemo(() => findCue(cues, t), [cues, t])

  if (!visible || !cue) return null

  return (
    <div className={styles.layer} aria-live="polite">
      <span className={styles.text} style={{ fontSize: `${17 * fontScale}px` }}>
        {cue.text}
      </span>
    </div>
  )
}
