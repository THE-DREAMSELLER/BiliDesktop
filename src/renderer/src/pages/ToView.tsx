/**
 * 稍后再看
 *
 * 带缓存：从视频详情页返回时不再重新请求，也不会闪加载圈。
 */
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import { clearPageCache, readCache, writeCache } from '../lib/pageCache'
import styles from './UserPages.module.css'

/** 用户随时会在视频页增删「稍后再看」，只缓存 60 秒 */
const CACHE_TTL = 60 * 1000

/** 整个列表只有一屏，缓存键不需要分页参数 */
const CACHE_KEY = 'toview'

export function ToViewPage(): JSX.Element {
  const { toast } = useApp()
  const navigate = useNavigate()

  /* 首屏状态直接从缓存初始化：命中时 loading 为 false，
   * 第一帧就有内容，不会闪加载圈。 */
  const initial = readCache<VideoCard[]>(CACHE_KEY, CACHE_TTL)
  const [videos, setVideos] = useState<VideoCard[]>(initial?.data ?? [])
  const [loading, setLoading] = useState(!initial?.data)
  const [error, setError] = useState('')

  /**
   * 加载列表。
   *
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const load = useCallback(async (useCache = true): Promise<void> => {
    /* 命中过期缓存时进入静默刷新：旧内容已经上屏，不再切到加载态 */
    let silent = false

    if (useCache) {
      const hit = readCache<VideoCard[]>(CACHE_KEY, CACHE_TTL)
      if (hit) {
        setVideos(hit.data)
        setError('')
        /* 数据新鲜 → 直接用，不发请求 */
        if (!hit.stale) {
          setLoading(false)
          return
        }
        /* 数据过期 → 先用旧列表，继续往下走做静默刷新 */
        silent = true
      }
    }

    if (!silent) setLoading(true)
    setError('')
    try {
      const list = unwrap(await window.bili.toView())
      setVideos(list)
      writeCache(CACHE_KEY, list)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const remove = async (aid: number, e: React.MouseEvent): Promise<void> => {
    e.stopPropagation()
    try {
      unwrap(await window.bili.toViewDel(aid))
      setVideos((prev) => prev.filter((v) => v.aid !== aid))
      /* 用户主动删了条目：缓存已经不代表真实列表了，直接失效，
       * 否则下次进来会看到刚删掉的那个视频。 */
      clearPageCache('toview')
      toast('已移除', 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  /* 只有「完全没有内容可展示」时才让加载圈 / 错误态整页接管 */
  if (loading && videos.length === 0) {
    return (
      <div className={styles.loadingBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error && videos.length === 0) {
    return <ErrorState message={error} onRetry={() => void load(false)} />
  }

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <h2>稍后再看</h2>
        <span className={styles.count}>{videos.length} 个视频</span>
        {videos.length > 0 && (
          <button className={styles.playAllBtn} onClick={() => navigate('/playlist')}>
            ▶ 播放全部
          </button>
        )}
      </div>

      {videos.length === 0 ? (
        <EmptyState
          icon="🕐"
          title="稍后再看是空的"
          desc="在视频页点击「稍后再看」，即可加入列表"
        />
      ) : (
        <div className={styles.listGrid}>
          {videos.map((v, i) => (
            <div key={v.bvid} className={styles.toViewItem}>
              <VideoCardItem video={v} />
              <button
                className={styles.removeBtn}
                onClick={(e) => void remove(v.aid, e)}
                title="移除"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
