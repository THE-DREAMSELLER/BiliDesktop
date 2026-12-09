/**
 * 分区浏览：左侧一级分区，顶部二级分区，右侧视频列表
 */
import { useCallback, useEffect, useState } from 'react'
import type { VideoCard } from '../../../shared/types'
import { REGIONS, type SubRegion } from '../../../shared/regions'
import { VideoCardItem } from '../components/VideoCard'
import { ErrorState, GridSkeleton, Pagination } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { unwrap } from '../lib/format'
import { scrollContentToTop } from '../lib/useInfiniteScroll'
import styles from './Regions.module.css'

/** 前端配置的一级/二级分区，与主进程 REGIONS 保持一致 */


export function RegionsPage(): JSX.Element {
  const { settings } = useApp()
  const [activeRegion, setActiveRegion] = useState(0)
  const [activeTid, setActiveTid] = useState<number>(REGIONS[0].subs[0].id)
  const [activeName, setActiveName] = useState<string>(REGIONS[0].subs[0].name)
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const region = REGIONS[activeRegion]

  const load = useCallback(
    async (tid: number, name: string, p: number): Promise<void> => {
      setLoading(true)
      setError('')
      try {
        const res = unwrap(await window.bili.region({ tid, name, page: p }))
        // 自动屏蔽黑名单中的分区/UP/关键词/隐藏视频
        const filtered = applyBlockFilter(res.list, buildRule(settings))
        setVideos(filtered)
        setHasMore(res.hasMore)
        setTotal(res.page.total)
      } catch (err) {
        setError((err as Error).message)
        setVideos([])
      } finally {
        setLoading(false)
      }
    },
    [settings]
  )

  useEffect(() => {
    void load(activeTid, activeName, page)
  }, [activeTid, activeName, page, load])

  const switchRegion = (index: number, sub?: SubRegion): void => {
    const nextSub = sub ?? REGIONS[index].subs[0]
    // 重复点击当前分区：换一批（翻到下一页）
    if (index === activeRegion && nextSub.id === activeTid) {
      void goNextBatch()
      return
    }
    setActiveRegion(index)
    setActiveTid(nextSub.id)
    setActiveName(nextSub.name)
    setPage(1)
  }

  const switchSub = (sub: SubRegion): void => {
    // 重复点击当前二级分区：换一批
    if (sub.id === activeTid) {
      void goNextBatch()
      return
    }
    setActiveTid(sub.id)
    setActiveName(sub.name)
    setPage(1)
  }

  /** 换一批：翻到下一页；已到底则回到第 1 页并强制刷新 */
  const goNextBatch = async (): Promise<void> => {
    const next = hasMore ? page + 1 : 1
    if (next === page) {
      await load(activeTid, activeName, next)
    } else {
      setPage(next)
    }
  }

  return (
    <div className={styles.page}>
      <div className={styles.regionBar}>
        {REGIONS.map((r, i) => (
          <button
            key={r.id}
            className={`${styles.regionBtn} ${i === activeRegion ? styles.regionActive : ''}`}
            onClick={() => switchRegion(i)}
          >
            <span className={styles.regionIcon}>{r.icon}</span>
            <span>{r.name}</span>
          </button>
        ))}
      </div>

      <div className={styles.subBar}>
        {region.subs.map((sub) => (
          <button
            key={sub.id}
            className={`${styles.subBtn} ${sub.id === activeTid ? styles.subActive : ''}`}
            onClick={() => switchSub(sub)}
          >
            {sub.name}
          </button>
        ))}
        {total > 0 && <span className={styles.totalHint}>共 {total} 个视频</span>}
      </div>

      {loading ? (
        <GridSkeleton count={12} />
      ) : error ? (
        <ErrorState message={error} onRetry={() => load(activeTid, activeName, page)} />
      ) : (
        <>
          <div className={styles.grid}>
            {videos.map((v, i) => (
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
        </>
      )}
    </div>
  )
}
