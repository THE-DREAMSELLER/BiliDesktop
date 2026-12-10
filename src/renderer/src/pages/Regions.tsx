/**
 * 分区浏览：左侧一级分区，顶部二级分区，右侧视频列表
 *
 * 带缓存：从视频详情页返回时不再重新请求，也不会重置回第 1 页。
 */
import { useCallback, useEffect, useState } from 'react'
import type { VideoCard } from '../../../shared/types'
import { REGIONS, type SubRegion } from '../../../shared/regions'
import { VideoCardItem } from '../components/VideoCard'
import { ErrorState, GridSkeleton, Pagination } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { unwrap } from '../lib/format'
import { readCache, writeCache } from '../lib/pageCache'
import { scrollContentToTop } from '../lib/useInfiniteScroll'
import styles from './Regions.module.css'

/** 分区内容变化慢，5 分钟内复用缓存 */
const CACHE_TTL = 5 * 60 * 1000

/**
 * 缓存里的是一页的原始数据。
 *
 * 注意存的是接口原始列表而不是屏蔽后的列表：屏蔽规则随时可能被用户改，
 * 如果缓存过滤后的结果，改完规则回到这一页会看到旧规则下的列表。
 */
interface PageData {
  videos: VideoCard[]
  hasMore: boolean
  total: number
}

/** 前端配置的一级/二级分区，与主进程 REGIONS 保持一致 */

export function RegionsPage(): JSX.Element {
  const { settings } = useApp()
  const [activeRegion, setActiveRegion] = useState(0)
  const [activeTid, setActiveTid] = useState<number>(REGIONS[0].subs[0].id)
  const [activeName, setActiveName] = useState<string>(REGIONS[0].subs[0].name)

  /* 首屏状态直接从缓存初始化：命中时 loading 为 false，
   * 第一帧就有内容，不会闪骨架屏。 */
  const initial = readCache<PageData>(`regions:${REGIONS[0].subs[0].id}:1`, CACHE_TTL)
  const [videos, setVideos] = useState<VideoCard[]>(
    initial ? applyBlockFilter(initial.data.videos, buildRule(settings)) : []
  )
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(initial?.data.hasMore ?? true)
  const [total, setTotal] = useState(initial?.data.total ?? 0)
  const [loading, setLoading] = useState(!initial?.data)
  const [error, setError] = useState('')

  const region = REGIONS[activeRegion]

  /**
   * 加载某一页。
   *
   * @param p         页码
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const load = useCallback(
    async (tid: number, name: string, p: number, useCache = true): Promise<void> => {
      const key = `regions:${tid}:${p}`
      const rule = buildRule(settings)
      /* 命中过期缓存时进入静默刷新：旧内容已经上屏，不再切到加载态 */
      let silent = false

      if (useCache) {
        const hit = readCache<PageData>(key, CACHE_TTL)
        if (hit) {
          setVideos(applyBlockFilter(hit.data.videos, rule))
          setHasMore(hit.data.hasMore)
          setTotal(hit.data.total)
          setError('')
          /* 数据新鲜 → 直接用，不发请求 */
          if (!hit.stale) {
            setLoading(false)
            return
          }
          /* 数据过期 → 先用旧数据，继续往下走做静默刷新。
           * 骨架屏的显示条件里带了「列表为空」，所以不会把旧内容顶掉。 */
          silent = true
        }
      }

      if (!silent) setLoading(true)
      setError('')
      try {
        const res = unwrap(await window.bili.region({ tid, name, page: p }))
        const data: PageData = { videos: res.list, hasMore: res.hasMore, total: res.page.total }
        // 自动屏蔽黑名单中的分区/UP/关键词/隐藏视频
        setVideos(applyBlockFilter(data.videos, rule))
        setHasMore(data.hasMore)
        setTotal(data.total)
        writeCache(key, data)
      } catch (err) {
        /* 失败时不清空列表：已有旧数据就继续展示，错误只在「什么都没得看」时整页接管 */
        setError((err as Error).message)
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
      await load(activeTid, activeName, next, false)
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

      {loading && videos.length === 0 ? (
        <GridSkeleton count={12} />
      ) : error && videos.length === 0 ? (
        <ErrorState
          message={error}
          onRetry={() => load(activeTid, activeName, page, false)}
        />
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
