/**
 * 观看历史
 *
 * 视频历史来自 B 站官方接口（/x/v2/history），直播历史是本地记录的
 * （官方历史接口不返回直播）。两路数据在这里合并成一条时间线，
 * 用角标区分「视频 / 直播」。
 *
 * 带缓存：从视频详情页返回时不再重新请求，也不会重置回第 1 页。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LiveHistoryItem, VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { unwrap } from '../lib/format'
import { readCache, writeCache } from '../lib/pageCache'
import { useInfiniteScroll } from '../lib/useInfiniteScroll'
import styles from './UserPages.module.css'

/**
 * 历史 60 秒就过期：用户看完一个视频、进一个直播间都会立刻改变它，
 * 缓存留太久会看不到刚看过的记录。
 */
const CACHE_TTL = 60 * 1000

/** 一页视频历史（缓存原始列表，去重仍在 loadMore 里做） */
interface PageData {
  videos: VideoCard[]
  hasMore: boolean
}

/** 秒数格式化为 mm:ss 或 h:mm:ss */
function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
  return `${m}:${String(ss).padStart(2, '0')}`
}

/** 相对时间：「刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 日期」 */
function fmtRelative(ts: number): string {
  if (!ts) return ''
  const diff = Math.floor(Date.now() / 1000) - ts
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`
  const d = new Date(ts * 1000)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

export function HistoryPage(): JSX.Element {
  const navigate = useNavigate()

  /* 首屏状态直接从缓存初始化：命中时 loading 为 false，
   * 第一帧就有内容，不会闪加载圈。 */
  const initialHistory = readCache<PageData>('history:1', CACHE_TTL)
  const initialLives = readCache<LiveHistoryItem[]>('history:lives', CACHE_TTL)
  const [videos, setVideos] = useState<VideoCard[]>(initialHistory?.data.videos ?? [])
  /** 本地记录的直播观看历史 */
  const [lives, setLives] = useState<LiveHistoryItem[]>(initialLives?.data ?? [])
  /** 与 videos 同步的 ref，供 loadMore 去重时读取最新值（避免闭包拿到旧数组） */
  const videosRef = useRef<VideoCard[]>([])
  const [loading, setLoading] = useState(!initialHistory?.data)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [hasMore, setHasMore] = useState(initialHistory?.data.hasMore ?? true)
  /** 加载更多失败时的提示（接口偶发风控/超时时给出重试入口，而不是静默失败） */
  const [moreError, setMoreError] = useState('')
  /** 已加载到第几页（/x/v2/history 是页码分页） */
  const pageRef = useRef(0)
  const sentinelRef = useRef<HTMLDivElement>(null)
  /** 防止 IntersectionObserver 在滚动中重复触发同一个请求 */
  const fetchingRef = useRef(false)

  /**
   * 加载第一页。
   *
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const loadFirst = useCallback(async (useCache = true): Promise<void> => {
    const key = 'history:1'
    /* 命中过期缓存时进入静默刷新：旧内容已经上屏，不再切到加载态 */
    let silent = false

    if (useCache) {
      const hit = readCache<PageData>(key, CACHE_TTL)
      if (hit) {
        setVideos(hit.data.videos)
        setHasMore(hit.data.hasMore)
        pageRef.current = 1
        setError('')
        /* 数据新鲜 → 直接用，不发请求 */
        if (!hit.stale) {
          setLoading(false)
          return
        }
        /* 数据过期 → 先用旧数据，继续往下走做静默刷新。
         * 加载圈的显示条件里带了「列表为空」，所以不会把旧内容顶掉。 */
        silent = true
      }
    }

    if (!silent) setLoading(true)
    setError('')
    setMoreError('')
    pageRef.current = 0
    try {
      const res = unwrap(await window.bili.history({ page: 1, maxAid: 0 }))
      const data: PageData = { videos: res.list, hasMore: res.hasMore }
      setVideos(data.videos)
      setHasMore(data.hasMore)
      pageRef.current = 1
      writeCache(key, data)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  const loadMore = useCallback(async (): Promise<void> => {
    if (fetchingRef.current || loading || !hasMore) return
    fetchingRef.current = true
    setLoadingMore(true)
    setMoreError('')
    const nextPage = pageRef.current + 1
    const key = `history:${nextPage}`
    try {
      /* 这一页还在缓存有效期内：直接续上，不再请求。
       * 翻页也走缓存，是为了「返回后滚到底部」时不会又发一轮请求。 */
      const hit = readCache<PageData>(key, CACHE_TTL)
      if (hit && !hit.stale) {
        const cached = hit.data.videos
        setVideos((prev) => {
          const seen = new Set(prev.map((v) => v.bvid))
          return [...prev, ...cached.filter((v) => !seen.has(v.bvid))]
        })
        pageRef.current = nextPage
        if (cached.length === 0) setHasMore(false)
        return
      }

      const res = unwrap(await window.bili.history({ page: nextPage, maxAid: 0 }))
      const data: PageData = { videos: res.list, hasMore: res.hasMore }
      writeCache(key, data)
      const fresh = data.videos.filter((v) => !videosRef.current.some((o) => o.bvid === v.bvid))
      if (fresh.length > 0) {
        setVideos((prev) => {
          const seen = new Set(prev.map((v) => v.bvid))
          return [...prev, ...data.videos.filter((v) => !seen.has(v.bvid))]
        })
      }
      pageRef.current = nextPage
      // 只有「本页没有任何数据」才说明到底了；
      // 本页全是重复数据（例如历史记录有新观看导致整体前移）时继续往下翻。
      if (data.videos.length === 0) setHasMore(false)
    } catch (err) {
      // 不再静默吞掉：显示原因并提供「重试」
      setMoreError((err as Error).message || '加载更多失败')
    } finally {
      fetchingRef.current = false
      setLoadingMore(false)
    }
  }, [loading, hasMore])

  useEffect(() => {
    void loadFirst()
  }, [loadFirst])

  /* 加载本地直播历史（和视频历史并行，互不阻塞） */
  useEffect(() => {
    let alive = true
    void (async () => {
      const key = 'history:lives'
      const hit = readCache<LiveHistoryItem[]>(key, CACHE_TTL)
      if (hit && !hit.stale) {
        if (alive) setLives(hit.data)
        return
      }
      try {
        const r = await window.bili.live.history.list()
        if (alive && r.ok) {
          setLives(r.data)
          writeCache(key, r.data)
        }
      } catch {
        /* 直播历史读不到不影响视频历史 */
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  // 保持 ref 与 state 同步
  useEffect(() => {
    videosRef.current = videos
  }, [videos])

  // 无限滚动：哨兵进入视口时加载下一页
  useInfiniteScroll(sentinelRef, () => void loadMore(), hasMore, '300px')

  /* 只有「完全没有内容可展示」时才让加载圈 / 错误态整页接管 */
  if (loading && videos.length === 0 && lives.length === 0) {
    return (
      <div className={styles.loadingBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error && videos.length === 0 && lives.length === 0) {
    return <ErrorState message={error} onRetry={() => loadFirst(false)} />
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <h2>观看历史</h2>
        <span className={styles.count}>
          {videos.length + lives.length} 条记录
          {lives.length > 0 && ` · 含 ${lives.length} 场直播`}
        </span>
      </div>

      {videos.length === 0 && lives.length === 0 ? (
        <EmptyState icon="🕐" title="还没有观看记录" desc="看过的视频和直播会出现在这里" />
      ) : (
        <div className={styles.listGrid}>
          {/* ---------- 直播历史（置顶，按时间倒序） ---------- */}
          {lives.map((l) => (
            <div key={`live-${l.roomId}`} className={styles.histItem}>
              <div
                className={styles.liveCard}
                onClick={() => navigate(`/live?room=${l.roomId}`)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    navigate(`/live?room=${l.roomId}`)
                  }
                }}
              >
                <div className={styles.liveCoverWrap}>
                  <img
                    className={styles.liveCover}
                    src={l.cover}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                  {/* 直播标识：红色角标 + 圆点，一眼区分视频和直播 */}
                  <span className={styles.liveBadge}>
                    <span className={styles.liveBadgeDot} />
                    直播
                  </span>
                </div>
                <div className={styles.liveMeta}>
                  <span className={styles.liveTitle}>{l.title || '直播间'}</span>
                  <span className={styles.liveSub}>
                    {l.uname && `${l.uname} · `}
                    {l.areaName}
                  </span>
                  <span className={styles.liveTime}>{fmtRelative(l.viewAt)}</span>
                </div>
              </div>
            </div>
          ))}

          {/* ---------- 视频历史 ---------- */}
          {videos.map((v, i) => (
            <div key={v.bvid} className={styles.histItem}>
              <VideoCardItem
                video={v}
                onClick={() => {
                  // 带上观看进度跳转，实现「从上次位置续播」
                  const t = v.progress && v.progress > 3 ? Math.floor(v.progress) : 0
                  navigate(t > 0 ? `/video/${v.bvid}?t=${t}` : `/video/${v.bvid}`)
                }}
              />
              {typeof v.progress === 'number' && v.progress > 0 && v.duration > 0 && (
                <div className={styles.histProgress}>
                  <div className={styles.histBar}>
                    <div
                      className={styles.histBarFill}
                      style={{
                        width: `${Math.min(100, Math.round((v.progress / v.duration) * 100))}%`
                      }}
                    />
                  </div>
                  <span className={styles.histLabel}>
                    {v.progress >= v.duration - 5
                      ? '已看完'
                      : `看到 ${fmtTime(v.progress)} / ${fmtTime(v.duration)}`}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div ref={sentinelRef} className={styles.sentinel}>
        {loadingMore && <Spinner size={22} />}
        {!loadingMore && moreError && (
          <div className={styles.moreError}>
            <span>{moreError}</span>
            <button className={styles.moreRetry} onClick={() => void loadMore()}>
              重试
            </button>
          </div>
        )}
        {!loadingMore && !moreError && !hasMore && videos.length > 0 && (
          <span className={styles.moreEnd}>没有更多了</span>
        )}
      </div>
    </div>
  )
}
