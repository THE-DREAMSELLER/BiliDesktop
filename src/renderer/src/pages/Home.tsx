/**
 * 首页推荐
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RecommendItem } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { ErrorState, GridSkeleton, SectionHeader, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { unwrap } from '../lib/format'
import { useInfiniteScroll } from '../lib/useInfiniteScroll'
import styles from './Home.module.css'

/**
 * 首页数据缓存（模块级）。
 * 从视频详情页返回时直接复用，不再重新请求，避免"返回后列表被刷新"。
 */
let homeCache: RecommendItem[] | null = null
let homeCacheBrush = 0
let homeCacheFresh = 2

export function HomePage(): JSX.Element {
  const { settings } = useApp()
  const [videos, setVideos] = useState<RecommendItem[]>(homeCache ?? [])
  const [loading, setLoading] = useState(!homeCache)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  /** 加载更多失败（与首屏错误区分，不影响已加载内容） */
  const [moreError, setMoreError] = useState('')
  const pageRef = useRef(homeCacheBrush)
  const freshIdxRef = useRef(homeCacheFresh)
  /** brush 参数每换一批 +1，是让推荐接口返回不同内容的关键 */
  const brushRef = useRef(homeCacheBrush)
  const sentinelRef = useRef<HTMLDivElement>(null)

  // 黑名单过滤
  const rule = useMemo(() => buildRule(settings), [settings])
  const visibleVideos = useMemo(() => applyBlockFilter(videos, rule), [videos, rule])

  const loadFirst = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      // "换一批"需要改变 fresh_idx 和 brush 才能真正拉取不同内容；
      // 固定传 page:0 / freshIdx:1 会永远返回同一批
      const list = unwrap(await window.bili.recommend({ page: 0, freshIdx: 1 }))
      const next = dedupe(list)
      setVideos(next)
      homeCache = next
      pageRef.current = 0
      freshIdxRef.current = 2
      homeCacheFresh = 2
      brushRef.current = 0
      homeCacheBrush = 0
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  /** 换一批：推进 brush 与 fresh_idx，丢弃已有列表重新拉取 */
  const refresh = useCallback(async (): Promise<void> => {
    if (refreshing) return
    setRefreshing(true)
    setError('')
    try {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const nextBrush = (brushRef.current += 1)
      const nextFresh = (freshIdxRef.current += 3)
      const list = unwrap(
        await window.bili.recommend({ page: nextBrush, freshIdx: nextFresh })
      )
      // 与当前列表对比：若返回内容与上一批高度重合，再推一次
      setVideos((prev) => {
        const prevIds = new Set(prev.map((v) => v.bvid))
        const fresh = list.filter((v) => !prevIds.has(v.bvid))
        const next = fresh.length >= 6 ? dedupe(fresh) : dedupe(list)
        homeCache = next
        return next
      })
      pageRef.current = nextBrush
      homeCacheBrush = nextBrush
      homeCacheFresh = freshIdxRef.current
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setRefreshing(false)
    }
  }, [refreshing])

  const loadMore = useCallback(async (): Promise<void> => {
    if (loadingMore || loading) return
    setLoadingMore(true)
    setMoreError('')
    try {
      pageRef.current += 1
      const list = unwrap(
        await window.bili.recommend({ page: pageRef.current, freshIdx: freshIdxRef.current })
      )
      freshIdxRef.current += 1
      setVideos((prev) => {
        const next = dedupe([...prev, ...list])
        homeCache = next
        return next
      })
    } catch (err) {
      /* 加载更多失败必须给用户可见的反馈 + 重试入口。
       * 原来完全吞掉异常，哨兵处只有一个 Spinner，
       * 用户看到的是「一直转圈、永远加载不出新内容」。 */
      pageRef.current -= 1
      setMoreError((err as Error).message || '加载更多失败')
    } finally {
      setLoadingMore(false)
    }
  }, [loadingMore, loading])

  useEffect(() => {
    // 已有缓存（例如从视频页返回）时不重新请求，避免列表被刷新
    if (homeCache && homeCache.length > 0) {
      setLoading(false)
      return
    }
    void loadFirst()
  }, [loadFirst])

  // 无限滚动：哨兵进入视口时加载下一页
  useInfiniteScroll(sentinelRef, () => void loadMore(), true, '400px')

  if (loading) {
    return (
      <div>
        <SectionHeader title="首页推荐" />
        <GridSkeleton count={12} />
      </div>
    )
  }

  if (error) {
    return <ErrorState message={error} onRetry={loadFirst} />
  }

  return (
    <div className={styles.page}>
      <SectionHeader
        title="首页推荐"
        extra={
          <button
            className={`${styles.refreshBtn} ${refreshing ? styles.refreshing : ''}`}
            onClick={() => void refresh()}
            disabled={refreshing}
          >
            <span className={refreshing ? styles.spin : ''}>↻</span>
            {refreshing ? ' 换一批中…' : ' 换一批'}
          </button>
        }
      />

      <div className={styles.grid}>
        {visibleVideos.map((video, idx) => (
          <VideoCardItem
            key={video.bvid}
            video={video}
            badge={video.rcmdReason}
          />
        ))}
      </div>

      <div ref={sentinelRef} className={styles.sentinel}>
        {loadingMore && <Spinner size={26} />}
        {/* 加载更多失败：给出可见提示 + 重试，而不是无限转圈 */}
        {!loadingMore && moreError && (
          <div className={styles.moreError}>
            <span>{moreError}</span>
            <button className={styles.moreRetry} onClick={() => void loadMore()}>
              重试
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** 按 bvid 去重 */
function dedupe(list: RecommendItem[]): RecommendItem[] {
  const seen = new Set<string>()
  return list.filter((v) => {
    if (!v.bvid || seen.has(v.bvid)) return false
    seen.add(v.bvid)
    return true
  })
}
