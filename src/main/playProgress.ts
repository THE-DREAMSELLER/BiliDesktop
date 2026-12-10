/**
 * 本地播放进度记忆（跨会话续播）。
 *
 * ## 和「观看历史」的区别
 *
 * 项目里已经有 `historyReport` 把进度上报给 B 站，但那是**服务端**数据，
 * 有两个局限：
 *   1. 必须登录才有效，未登录用户完全没有续播
 *   2. 拉回来的是「最近观看列表」，要找到某个视频的进度还得翻列表
 *
 * 所以这里再存一份**纯本地**的：key 用 bvid + cid，直接查表就能拿到
 * 上次看到第几秒。关掉软件、重装、甚至没登录，都能续上。
 *
 * ## 为什么不复用 settings.json
 *
 * 设置文件是「用户改的配置」，而播放进度是「高频写入的运行时数据」。
 * 混在一起会导致每次播放进度变化都触发设置落盘（250ms 防抖），
 * 而且用户重置设置时会把进度一起清掉 —— 这不是用户预期的。
 *
 * ## 存储策略
 *
 * - 位置：`userData/play-progress.json`
 * - 上限 500 条，超出按「最久没看」淘汰（用户真正在追的都在前面）
 * - 写入防抖 3 秒：`timeupdate` 事件每秒触发好几次，直接落盘会把
 *   磁盘写爆（机械盘上尤其明显）
 * - 进度小于 5 秒不记（刚点开就关掉不该续播），
 *   距结尾小于 15 秒视为「已看完」，清除记录（否则下次进来直接结束）
 */

import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

/** 单条播放进度 */
export interface PlayProgress {
  /** 视频 bvid */
  bvid: string
  /** 分P 的 cid（同一稿件不同分P是不同进度） */
  cid: number
  /** 上次播放位置（秒） */
  position: number
  /** 视频总时长（秒），用于判断「是否接近结尾」 */
  duration: number
  /** 最后更新时间（毫秒时间戳） */
  updatedAt: number
}

/** 最多保留多少条 */
const MAX_ITEMS = 500

/** 小于这个秒数不记录（刚点开就关） */
const MIN_POSITION = 5

/** 距结尾小于这个秒数视为看完，清掉记录 */
const NEAR_END = 15

function filePath(): string {
  return join(app.getPath('userData'), 'play-progress.json')
}

function readAll(): PlayProgress[] {
  try {
    if (!existsSync(filePath())) return []
    const raw = readFileSync(filePath(), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    /* 过滤掉结构不对的条目，避免一个坏数据导致整个续播功能崩掉 */
    return parsed.filter(
      (x): x is PlayProgress =>
        !!x &&
        typeof (x as PlayProgress).bvid === 'string' &&
        typeof (x as PlayProgress).cid === 'number' &&
        typeof (x as PlayProgress).position === 'number'
    )
  } catch {
    return []
  }
}

/** 内存中的镜像，避免每次读取都读盘 */
let cache: PlayProgress[] | null = null

function ensureLoaded(): PlayProgress[] {
  if (!cache) cache = readAll()
  return cache
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 落盘（防抖 3 秒）。
 *
 * 3 秒是权衡：太短会频繁写盘（机械盘上能听到咔咔声），
 * 太长则「看完立刻关软件」会丢最后一次进度。
 * 配合 `flushPlayProgress()` 在退出前强制落盘，两边都兼顾。
 */
function scheduleSave(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    writeNow()
  }, 3000)
}

function writeNow(): void {
  if (!cache) return
  try {
    const p = filePath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(cache), 'utf8')
  } catch {
    /* 写盘失败不影响播放 */
  }
}

/** 生成存储键。同一稿件的不同分P要分开记。 */
function keyOf(bvid: string, cid: number): string {
  return `${bvid}:${cid}`
}

/**
 * 读取某个视频的续播位置。
 *
 * @returns 没有记录、或记录已失效（接近结尾）时返回 null
 */
export function getPlayProgress(bvid: string, cid: number): PlayProgress | null {
  const list = ensureLoaded()
  const hit = list.find((x) => x.bvid === bvid && x.cid === cid)
  if (!hit) return null
  if (hit.position < MIN_POSITION) return null
  /* 距结尾太近就不续播了，否则用户点开直接跳到片尾 */
  if (hit.duration > 0 && hit.duration - hit.position < NEAR_END) return null
  return hit
}

/**
 * 记录播放进度。
 *
 * @param duration 总时长（秒）。传 0 表示未知（例如直播或时长还没解析出来）
 */
export function savePlayProgress(
  bvid: string,
  cid: number,
  position: number,
  duration: number
): void {
  if (!bvid || !cid) return
  const list = ensureLoaded()

  /* 太靠前不记；接近结尾则删除记录 */
  if (position < MIN_POSITION || (duration > 0 && duration - position < NEAR_END)) {
    const idx = list.findIndex((x) => x.bvid === bvid && x.cid === cid)
    if (idx >= 0) {
      list.splice(idx, 1)
      scheduleSave()
    }
    return
  }

  const item: PlayProgress = {
    bvid,
    cid,
    position: Math.floor(position),
    duration: Math.floor(duration),
    updatedAt: Date.now()
  }

  const idx = list.findIndex((x) => x.bvid === bvid && x.cid === cid)
  if (idx >= 0) list.splice(idx, 1)
  /* 放到最前面：最近看的排前面，淘汰时从尾部删 */
  list.unshift(item)

  if (list.length > MAX_ITEMS) list.length = MAX_ITEMS

  scheduleSave()
}

/** 清除某个视频的进度（例如用户选择「从头播放」） */
export function clearPlayProgress(bvid: string, cid: number): void {
  const list = ensureLoaded()
  const idx = list.findIndex((x) => x.bvid === bvid && x.cid === cid)
  if (idx >= 0) {
    list.splice(idx, 1)
    scheduleSave()
  }
}

/**
 * 强制落盘。退出前调用，避免防抖窗口内的最后一次进度丢失。
 */
export function flushPlayProgress(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  writeNow()
}
