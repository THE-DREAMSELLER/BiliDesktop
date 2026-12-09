/**
 * 屏蔽过滤：根据设置中的黑名单过滤视频列表。
 *
 * 支持四类屏蔽：
 *  - 隐藏的视频（不感兴趣）
 *  - 屏蔽的分区（tid）
 *  - 屏蔽的 UP 主（mid）
 *  - 屏蔽的关键词/标签（标题命中即隐藏）
 */
import type { AppSettings, VideoCard } from '../../../shared/types'

export interface BlockRule {
  tids: Set<number>
  mids: Set<number>
  bvids: Set<string>
  keywords: string[]
}

export function buildRule(settings: AppSettings | null | undefined): BlockRule {
  const s = settings ?? ({} as AppSettings)
  return {
    tids: new Set((s.blockedTids ?? []).map((t) => Number(t.id))),
    mids: new Set((s.blockedMids ?? []).map((m) => Number(m.mid))),
    bvids: new Set((s.hiddenVideos ?? []).map((v) => v.bvid)),
    keywords: (s.blockedKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  }
}

/** 判断单条视频是否被屏蔽 */
export function isBlocked(v: VideoCard, rule: BlockRule): boolean {
  if (rule.bvids.has(v.bvid)) return true
  if (v.owner?.mid != null && rule.mids.has(Number(v.owner.mid))) return true
  if (v.tid != null && rule.tids.has(Number(v.tid))) return true
  if (rule.keywords.length > 0) {
    const title = (v.title ?? '').toLowerCase()
    if (rule.keywords.some((k) => title.includes(k))) return true
  }
  return false
}

/** 过滤列表 */
export function applyBlockFilter<T extends VideoCard>(list: T[], rule: BlockRule): T[] {
  if (rule.bvids.size === 0 && rule.mids.size === 0 && rule.tids.size === 0 && rule.keywords.length === 0) {
    return list
  }
  return list.filter((v) => !isBlocked(v, rule))
}
