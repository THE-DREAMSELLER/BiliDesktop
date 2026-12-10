/**
 * 热门排行
 *
 * 带缓存：从视频详情页返回时不再重新请求，也不会重置回第 1 页。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { ErrorState, GridSkeleton, Pagination, SectionHeader } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { unwrap } from '../lib/format'
import { readCache, writeCache } from '../lib/pageCache'
import { scrollContentToTop } from '../lib/useInfiniteScroll'
import styles from './Home.module.css'

/** 热门内容变化慢，5 分钟内复用缓存 */
const CACHE_TTL = 5 * 60 * 1000

interface PageData {
  videos: VideoCard[]
  hasMore: boolean
}

export function PopularPage(): JSX.Element {
  const { settings } = useApp()
  const [page, setPage] = useState(1)

  /* 首屏状态直接从缓存初始化：命中时 loading 为 false，
   * 第一帧就有内容，不会闪骨架屏。 */
  const initial = readCache<PageData>('popular:1', CACHE_TTL)
  const [videos, setVideos] = useState<VideoCard[]>(initial?.data.videos ?? [])
  const [hasMore, setHasMore] = useState(initial?.data.hasMore ?? true)
  const [loading, setLoading] = useState(!initial?.data)
  const [error, setError] = useState('')

  const rule = useMemo(() => buildRule(settings), [settings])
  const visibleVideos = useMemo(() => applyBlockFilter(videos, rule), [videos, rule])

  /**
   * 加载某一页。
   *
   * @param p         页码
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const load = useCallback(async (p: number, useCache = true): Promise<void> => {
    const key = `popular:${p}`

    if (useCache) {
      const hit = readCache<PageData>(key, CACHE_TTL)
      if (hit) {
        setVideos(hit.data.videos)
        setHasMore(hit.data.hasMore)
        setError('')
        /* 数据新鲜 → 直接用，不发请求 */
        if (!hit.stale) {
          setLoading(false)
          return
        }
        /* 数据过期 → 已经展示了旧内容，继续往下走做静默刷新。
         * 注意这里不 setLoading(true)，避免旧内容被骨架屏顶掉。 */
      }
    }

    /* 只有「完全没内容可展示」时才进入加载态 */
    if (videos.length === 0) setLoading(true)
    try {
      const res = unwrap(await window.bili.popular({ page: p }))
      const data: PageData = { videos: res.list, hasMore: res.hasMore }
      setVideos(data.videos)
      setHasMore(data.hasMore)
      setError('')
      writeCache(key, data)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    void load(page)
  }, [page, load])

  /* 只有完全没有数据时才让骨架屏接管 */
  if (loading && videos.length === 0) {
    return (
      <div>
        <SectionHeader title="热门排行" />
        <GridSkeleton count={12} />
      </div>
    )
  }

  if (error && videos.length === 0) {
    return <ErrorState message={error} onRetry={() => load(page, false)} />
  }

  return (
    <div className={styles.page}>
      <SectionHeader title="热门排行" />
      <div className={styles.grid}>
        {visibleVideos.map((v) => (
          <VideoCardItem key={v.bvid} video={v} />
        ))}
      </div>
      <Pagination
        page={page}
        hasMore={hasMore}
        loading={loading}
        onChange={(p) => {
          setPage(p)
          scrollContentToTop()
        }}
      />
    </div>
  )
}
