/**
 * 跳伞弹幕解析。
 *
 * B 站原生的「空降」弹幕：用户在弹幕里写「空降 1:30」，
 * 观看者点击后跳到 1:30。这类弹幕在 B 站客户端会显示降落伞图标。
 *
 * 这个模块负责从弹幕文本里识别出「目标时间点」，供播放器显示跳转按钮。
 *
 * 支持的写法（从社区脚本和实际弹幕里总结）：
 *   空降 1:30        空降1:30        空降 01:30
 *   1:30开始高能      1:30 空降
 *   1分30秒           1分30秒开始
 *   空降90秒          空降90s
 *   跳到 2:00         跳到2分10秒
 *   1.5 分（少见，但有人写）
 *   前方高能 1:30
 *
 * 反例（必须排除，否则会误跳）：
 *   「1:30」出现在「弹幕数量」「播放量」等语境 —— 这类没有时间前缀词
 *   单纯的数字（如「12345」）不是时间
 *   弹幕发送时间本身（弹幕的 time 字段）不是目标时间
 *
 * 设计取舍：宁可漏识别，也不要误识别。误跳会让用户错过内容，
 * 比不跳更糟。所以要求必须命中「前缀关键词」或「明确的 mm:ss 格式 + 上下文词」。
 */

/** 解析结果 */
export interface ParachutePoint {
  /** 弹幕在视频里的出现时间（秒）—— 播放到这一刻时提示 */
  at: number
  /** 要跳到的目标时间（秒） */
  target: number
  /** 原始弹幕文本 */
  text: string
  /** 命中的写法类型，便于调试与展示 */
  kind: string
  /** 置信度 0-1，用于排序与阈值过滤 */
  confidence: number
}

/** 触发词：这些词出现时，附近的 mm:ss 大概率是目标时间 */
const TRIGGER_WORDS = [
  '空降',
  '空投',
  '跳伞',
  '跳到',
  '跳转',
  '直达',
  '快进到',
  '直接看',
  '正片',
  '高能',
  '开始',
  '前方'
]

/** 「空降」类强触发词（单独出现就足够） */
const STRONG_WORDS = ['空降', '空投', '跳伞', '跳到', '直达', '快进到']

/** 明显的非时间语境，命中则直接放弃 */
const FALSE_POSITIVE = [
  '弹幕',
  '播放量',
  '粉丝',
  '点赞',
  '收藏',
  '投币',
  '等级',
  '价格',
  '元',
  '块',
  '小时前',
  '天前',
  '月前',
  '年前',
  '万',
  '亿'
]

/**
 * 从文本中提取候选时间（秒）。
 *
 * 按优先级依次尝试：
 *   1. hh:mm:ss
 *   2. mm:ss
 *   3. X分Y秒 / X分 / Y秒
 *   4. 纯数字（仅在强触发词旁边才认，且要合理）
 */
function extractTimes(text: string): { value: number; raw: string; kind: string }[] {
  const out: { value: number; raw: string; kind: string }[] = []

  // 1) hh:mm:ss
  for (const m of text.matchAll(/(\d{1,2}):(\d{1,2}):(\d{1,2})/g)) {
    const [raw, h, mi, s] = m
    const value = Number(h) * 3600 + Number(mi) * 60 + Number(s)
    if (Number(mi) < 60 && Number(s) < 60) out.push({ value, raw, kind: 'hh:mm:ss' })
  }
  if (out.length > 0) return out

  // 2) mm:ss
  for (const m of text.matchAll(/(\d{1,3}):(\d{1,2})/g)) {
    const [raw, mi, s] = m
    const value = Number(mi) * 60 + Number(s)
    if (Number(s) < 60) out.push({ value, raw, kind: 'mm:ss' })
  }
  if (out.length > 0) return out

  // 3) X分Y秒 / X分 / Y秒
  const fenMiao = text.match(/(\d{1,3})\s*分\s*(\d{1,2})\s*秒?/)
  if (fenMiao) {
    out.push({
      value: Number(fenMiao[1]) * 60 + Number(fenMiao[2]),
      raw: fenMiao[0],
      kind: 'X分Y秒'
    })
    return out
  }
  const fenOnly = text.match(/(\d{1,2}(?:\.\d)?)\s*分(?!钟前)/)
  if (fenOnly) {
    out.push({ value: Math.round(Number(fenOnly[1]) * 60), raw: fenOnly[0], kind: 'X分' })
    return out
  }
  const miaoOnly = text.match(/(\d{1,4})\s*秒/)
  if (miaoOnly) {
    out.push({ value: Number(miaoOnly[1]), raw: miaoOnly[0], kind: 'X秒' })
    return out
  }

  // 4) 纯数字（如「空降90」）—— 只认 10~7200 这个区间，避免把「空降3」当成 3 秒
  const plain = text.match(/(\d{2,4})/)
  if (plain) {
    const v = Number(plain[1])
    if (v >= 10 && v <= 7200) out.push({ value: v, raw: plain[0], kind: '纯数字' })
  }

  return out
}

/**
 * 解析单条弹幕，返回跳伞点（不是跳伞弹幕则返回 null）。
 *
 * @param text  弹幕文本
 * @param at    弹幕出现的时间（秒）
 * @param duration 视频总时长（秒），用于校验目标时间是否合理
 */
export function parseParachute(
  text: string,
  at: number,
  duration: number
): ParachutePoint | null {
  if (!text || text.length > 60) return null

  // 排除明显的非时间语境
  for (const w of FALSE_POSITIVE) {
    if (text.includes(w)) return null
  }

  const hasStrong = STRONG_WORDS.some((w) => text.includes(w))
  const hasTrigger = TRIGGER_WORDS.some((w) => text.includes(w))

  const times = extractTimes(text)
  if (times.length === 0) return null

  // 没有触发词时，只有「mm:ss / hh:mm:ss」这种明确格式才接受，
  // 且要求整条弹幕足够短（避免长句里偶然出现的数字）
  if (!hasTrigger) {
    const t = times[0]
    if (t.kind !== 'mm:ss' && t.kind !== 'hh:mm:ss') return null
    if (text.length > 16) return null
  }

  const cand = times[0]

  // 目标时间必须落在视频范围内，且要有意义（>3 秒，避免「空降0:00」）
  if (cand.value <= 3) return null
  if (duration > 0 && cand.value >= duration - 1) return null

  /* 目标时间应当比弹幕出现时间晚 —— 空降的意义就是往后跳。
   * 但也存在「前面是广告，空降回来」的场景，所以允许小幅往前，
   * 超过 60 秒的往前跳基本是误识别。 */
  if (duration > 0 && cand.value < at - 60) return null

  // 置信度：强触发词 + 明确时间格式 = 高
  let confidence = 0.5
  if (hasStrong) confidence += 0.3
  else if (hasTrigger) confidence += 0.15
  if (cand.kind === 'mm:ss' || cand.kind === 'hh:mm:ss') confidence += 0.15
  if (cand.kind === '纯数字') confidence -= 0.2
  // 文本越短越可信（长句里夹带的时间多半是聊天）
  if (text.length <= 10) confidence += 0.1
  confidence = Math.max(0, Math.min(1, confidence))

  return {
    at,
    target: Math.round(cand.value),
    text,
    kind: cand.kind,
    confidence: Math.round(confidence * 100) / 100
  }
}

/**
 * 从一整批弹幕里找出跳伞点，按目标时间聚合成「站点」。
 *
 * 为什么聚合：同一个时间点往往有几十条弹幕在喊「空降1:30」，
 * 全部显示会刷屏。按目标时间聚类，取最早的触发点 + 最高置信度，
 * 同时用「有多少人提到」作为可信度加权 —— 人多说明确实该跳。
 */
export function collectParachutePoints(
  danmaku: { text: string; time: number }[],
  duration: number,
  opts: { minConfidence?: number; mergeWindow?: number } = {}
): ParachutePoint[] {
  const minConfidence = opts.minConfidence ?? 0.6
  const mergeWindow = opts.mergeWindow ?? 5

  const points: ParachutePoint[] = []
  for (const d of danmaku) {
    const p = parseParachute(d.text, d.time, duration)
    if (p && p.confidence >= minConfidence) points.push(p)
  }

  // 按目标时间聚类（窗口内视为同一个点）
  points.sort((a, b) => a.target - b.target)
  const clusters: { target: number; items: ParachutePoint[] }[] = []
  for (const p of points) {
    const last = clusters[clusters.length - 1]
    if (last && Math.abs(p.target - last.target) <= mergeWindow) {
      last.items.push(p)
    } else {
      clusters.push({ target: p.target, items: [p] })
    }
  }

  return clusters.map((c) => {
    // 取置信度最高的一条作为代表
    const best = c.items.reduce((a, b) => (b.confidence > a.confidence ? b : a))
    // 触发时刻取最早的那条 —— 让用户尽早看到按钮
    const earliest = c.items.reduce((a, b) => (b.at < a.at ? b : a))
    // 提及人数越多，置信度越高（上限 1）
    const boost = Math.min(0.2, c.items.length * 0.02)
    return {
      ...best,
      at: earliest.at,
      confidence: Math.min(1, Math.round((best.confidence + boost) * 100) / 100)
    }
  })
}
