/**
 * 本地直播观看历史。
 *
 * 为什么自己做：B 站官方历史接口（/x/v2/history）只返回视频稿件，
 * 直播记录走的是另一套「看过的主播」接口，字段和视频完全不同，
 * 没法合并进同一个列表。而用户要的是「历史里能看到我进过哪些直播间」，
 * 所以在本地记录一份，和视频历史合并展示。
 *
 * 存储位置：userData/live-history.json
 * 上限 100 条，按时间倒序，同一房间只保留最近一次。
 */

import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

/** 一条直播观看记录 */
export interface LiveHistoryItem {
  /** 直播间号 */
  roomId: number
  /** 主播 mid */
  uid: number
  /** 主播昵称 */
  uname: string
  /** 主播头像 */
  face: string
  /** 直播间标题 */
  title: string
  /** 封面 */
  cover: string
  /** 分区名 */
  areaName: string
  /** 最后观看时间（秒级时间戳） */
  viewAt: number
}

/** 最多保留多少条 */
const MAX_ITEMS = 100

function filePath(): string {
  return join(app.getPath('userData'), 'live-history.json')
}

function readAll(): LiveHistoryItem[] {
  try {
    const p = filePath()
    if (!existsSync(p)) return []
    const raw = readFileSync(p, 'utf-8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (it): it is LiveHistoryItem =>
        typeof it?.roomId === 'number' && it.roomId > 0 && typeof it?.viewAt === 'number'
    )
  } catch {
    /* 文件损坏就当空历史，不要因为历史记录崩溃 */
    return []
  }
}

function writeAll(items: LiveHistoryItem[]): void {
  try {
    const p = filePath()
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(items.slice(0, MAX_ITEMS), null, 2), 'utf-8')
  } catch {
    /* 写失败不影响主流程 */
  }
}

/**
 * 记录一次直播观看。
 *
 * 同一房间重复进入只更新时间并挪到最前，不会堆出一堆重复条目。
 */
export function addLiveHistory(item: Omit<LiveHistoryItem, 'viewAt'>): LiveHistoryItem[] {
  const list = readAll().filter((it) => it.roomId !== item.roomId)
  const fresh: LiveHistoryItem = {
    ...item,
    viewAt: Math.floor(Date.now() / 1000)
  }
  const next = [fresh, ...list].slice(0, MAX_ITEMS)
  writeAll(next)
  return next
}

/** 读取全部直播历史（时间倒序） */
export function getLiveHistory(): LiveHistoryItem[] {
  return readAll()
}

/** 清空直播历史 */
export function clearLiveHistory(): void {
  writeAll([])
}

/** 删除单条 */
export function removeLiveHistory(roomId: number): LiveHistoryItem[] {
  const next = readAll().filter((it) => it.roomId !== roomId)
  writeAll(next)
  return next
}
