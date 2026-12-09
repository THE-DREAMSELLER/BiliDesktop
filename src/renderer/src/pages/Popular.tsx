/**
 * 热门排行
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { ErrorState, GridSkeleton, Pagination, SectionHeader } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { unwrap } from '../lib/format'
import { scrollContentToTop } from '../lib/useInfiniteScroll'
import styles from './Home.module.css'

export function PopularPage(): JSX.Element {
  const { settings } = useApp()
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const rule = useMemo(() => buildRule(settings), [settings])
  const visibleVideos = useMemo(() => applyBlockFilter(videos, rule), [videos, rule])

  const load = useCallback(async (p: number): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const res = unwrap(await window.bili.popular({ page: p }))
      setVideos(res.list)
      setHasMore(res.hasMore)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(page)
  }, [page, load])

  if (loading) {
    return (
      <div>
        <SectionHeader title="热门排行" />
        <GridSkeleton count={12} />
      </div>
    )
  }

  if (error) return <ErrorState message={error} onRetry={() => load(page)} />

  return (
    <div className={styles.page}>
      <SectionHeader title="热门排行" />
      <div className={styles.grid}>
        {visibleVideos.map((v, i) => (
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
