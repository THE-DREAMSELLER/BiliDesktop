/**
 * 我的收藏：左侧收藏夹列表，右侧内容
 *
 * 带缓存：从视频详情页返回时不再重新请求，也不会重置回第 1 页。
 */
import { useCallback, useEffect, useState } from 'react'
import type { FavFolder, VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, GridSkeleton, Pagination, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { formatCount, unwrap } from '../lib/format'
import { clearPageCache, readCache, writeCache } from '../lib/pageCache'
import styles from './UserPages.module.css'

/**
 * 收藏夹和内容都会被用户的操作（收藏/取消收藏）立刻改变，
 * 所以只缓存 60 秒。
 */
const CACHE_TTL = 60 * 1000

/** 收藏夹列表缓存 */
interface FoldersData {
  folders: FavFolder[]
}

/** 某个收藏夹的一页内容 */
interface PageData {
  videos: VideoCard[]
  hasMore: boolean
}

export function FavoritesPage(): JSX.Element {
  const { toast } = useApp()

  /* 首屏状态直接从缓存初始化：命中时第一帧就有内容，不会闪加载圈/骨架屏。 */
  const initialFolders = readCache<FoldersData>('fav:folders', CACHE_TTL)
  const [folders, setFolders] = useState<FavFolder[]>(initialFolders?.data.folders ?? [])
  const [activeId, setActiveId] = useState<number>(initialFolders?.data.folders[0]?.id ?? 0)
  const initialContent = activeId ? readCache<PageData>(`fav:${activeId}:1`, CACHE_TTL) : undefined
  const [videos, setVideos] = useState<VideoCard[]>(initialContent?.data.videos ?? [])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(initialContent?.data.hasMore ?? false)
  const [foldersLoading, setFoldersLoading] = useState(!initialFolders?.data)
  const [contentLoading, setContentLoading] = useState(Boolean(activeId) && !initialContent?.data)
  /** 隐私设置同步中（含回读校验，需数百毫秒） */
  const [privacyBusy, setPrivacyBusy] = useState(false)
  const [error, setError] = useState('')
  /** 收藏夹「内容」加载失败（与「收藏夹为空」严格区分） */
  const [contentError, setContentError] = useState('')

  /**
   * 应用收藏夹列表。
   *
   * 只在「还没有选中项」或「选中的收藏夹已不存在」时才自动选第一个。
   * 之前每次刷新都无条件 setActiveId(list[0].id)，导致切换隐私后
   * 界面跳回第一个收藏夹，用户看不到刚改的那个。
   */
  const applyFolders = useCallback((list: FavFolder[]): void => {
    setFolders(list)
    setActiveId((prev) => {
      if (prev && list.some((f) => f.id === prev)) return prev
      return list.length > 0 ? list[0].id : 0
    })
  }, [])

  /**
   * 加载收藏夹列表。
   *
   * @param useCache  是否允许命中缓存（需要和服务端对齐时传 false）
   */
  const loadFolders = useCallback(
    async (useCache = true): Promise<void> => {
      const key = 'fav:folders'
      /* 命中过期缓存时进入静默刷新：旧内容已经上屏，不再切到加载态 */
      let silent = false

      if (useCache) {
        const hit = readCache<FoldersData>(key, CACHE_TTL)
        if (hit) {
          applyFolders(hit.data.folders)
          setError('')
          /* 数据新鲜 → 直接用，不发请求 */
          if (!hit.stale) {
            setFoldersLoading(false)
            return
          }
          /* 数据过期 → 先用旧列表，继续往下走做静默刷新 */
          silent = true
        }
      }

      if (!silent) setFoldersLoading(true)
      setError('')
      try {
        const list = unwrap(await window.bili.favFolders())
        applyFolders(list)
        writeCache(key, { folders: list })
      } catch (err) {
        setError((err as Error).message)
      } finally {
        setFoldersLoading(false)
      }
    },
    [applyFolders]
  )

  /**
   * 加载某个收藏夹的一页内容。
   *
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const loadContent = useCallback(
    async (mediaId: number, p: number, useCache = true): Promise<void> => {
      if (!mediaId) return
      const key = `fav:${mediaId}:${p}`
      /* 命中过期缓存时进入静默刷新：旧内容已经上屏，不再切到加载态 */
      let silent = false

      if (useCache) {
        const hit = readCache<PageData>(key, CACHE_TTL)
        if (hit) {
          setVideos(hit.data.videos)
          setHasMore(hit.data.hasMore)
          setContentError('')
          /* 数据新鲜 → 直接用，不发请求 */
          if (!hit.stale) {
            setContentLoading(false)
            return
          }
          /* 数据过期 → 先用旧数据，继续往下走做静默刷新 */
          silent = true
        }
      }

      if (!silent) setContentLoading(true)
      setContentError('')
      try {
        const res = unwrap(await window.bili.favContent({ mediaId, page: p }))
        const data: PageData = { videos: res.list, hasMore: res.hasMore }
        setVideos(data.videos)
        setHasMore(data.hasMore)
        writeCache(key, data)
      } catch (err) {
        /* 内容加载失败必须与「收藏夹是空的」区分开。
         * 原实现把错误写进通用的 error，而错误 UI 只在 folders 为空时渲染，
         * 于是 folders 非空时直接落到「收藏夹是空的」空态 ——
         * 网络抖动/风控（-412）时用户会以为自己的收藏丢了。
         *
         * 这里不清空 videos：已有旧数据时由列表继续展示，只有本来就没内容才整块换成错误态。 */
        setContentError((err as Error).message || '加载失败')
      } finally {
        setContentLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    void loadFolders()
  }, [loadFolders])

  useEffect(() => {
    if (activeId) void loadContent(activeId, 1)
  }, [activeId, loadContent])

  /* 只有「完全没有内容可展示」时才让加载圈 / 错误态整页接管 */
  if (foldersLoading && folders.length === 0) {
    return (
      <div className={styles.loadingBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error && folders.length === 0) {
    return <ErrorState message={error} onRetry={() => void loadFolders(false)} />
  }

  const activeFolder = folders.find((f) => f.id === activeId)

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <h2>我的收藏</h2>
        <span className={styles.count}>{folders.length} 个收藏夹</span>
      </div>

      <div className={styles.favLayout}>
        {/* 收藏夹列表 */}
        <aside className={styles.folderList}>
          {folders.length === 0 && <div className={styles.noFolder}>还没有创建收藏夹</div>}
          {folders.map((f) => (
            <button
              key={f.id}
              className={`${styles.folderItem} ${f.id === activeId ? styles.folderActive : ''}`}
              onClick={() => {
                setActiveId(f.id)
                setPage(1)
              }}
            >
              <span className={styles.folderIcon}>📁</span>
              <span className={styles.folderName}>{f.title}</span>
              <span className={styles.folderCount}>{formatCount(f.media_count)}</span>
            </button>
          ))}
        </aside>

        {/* 内容 */}
        <div className={styles.favContent}>
          {activeFolder && (
            <div className={styles.folderTitle}>
              {activeFolder.title}
              <span className={styles.folderSub}>{activeFolder.media_count} 个视频</span>
              <button
                className={styles.privacyBtn}
                disabled={privacyBusy}
                onClick={async () => {
                  const nextPrivacy: 0 | 1 = activeFolder.privacy === 1 ? 0 : 1
                  setPrivacyBusy(true)
                  try {
                    // favEdit 内部会回读校验，未真正生效会抛错
                    const res = unwrap(
                      await window.bili.favEdit({
                        mediaId: activeFolder.id,
                        title: activeFolder.title,
                        privacy: nextPrivacy
                      })
                    )
                    const actual = res?.privacy ?? nextPrivacy
                    // 用服务端回读的真实值更新本地列表，避免显示与实际不一致
                    setFolders((prev) =>
                      prev.map((f) =>
                        f.id === activeFolder.id ? { ...f, privacy: actual } : f
                      )
                    )
                    /* 可见性变了：收藏夹列表与内容的缓存都不再可信，
                     * 清掉后下次进入重新拉取，避免回退时看到旧的公开/私密状态。 */
                    clearPageCache('fav:')
                    toast(actual === 1 ? '已设为私密' : '已设为公开', 'success')
                  } catch (err) {
                    toast((err as Error).message, 'error')
                    // 失败后重新拉取，确保显示与官方一致（这里必须跳过缓存）
                    await loadFolders(false)
                  } finally {
                    setPrivacyBusy(false)
                  }
                }}
                title="切换收藏夹可见性（同步到 B 站官方）"
              >
                {privacyBusy
                  ? '⏳ 同步中…'
                  : activeFolder.privacy === 1
                    ? '🔒 私密'
                    : '🌐 公开'}
              </button>
            </div>
          )}

          {contentLoading && videos.length === 0 ? (
            /* 用骨架屏而不是转圈：与首页/热门/搜索保持一致，
             * 骨架屏能让用户预判布局，感知上比 Spinner 更快。
             * 已有旧数据时不用骨架屏顶掉它，静默刷新即可。 */
            <GridSkeleton count={8} />
          ) : contentError && videos.length === 0 ? (
            /* 加载失败 ≠ 收藏夹为空。给出原因和重试入口，
             * 避免用户误以为自己的收藏丢了。 */
            <ErrorState
              message={`收藏内容加载失败：${contentError}`}
              onRetry={() => void loadContent(activeId, page, false)}
            />
          ) : videos.length === 0 ? (
            <EmptyState icon="📂" title="收藏夹是空的" desc="在视频页点收藏，内容会同步到这里" />
          ) : (
            <>
              <div className={styles.listGrid}>
                {videos.map((v, i) => (
                  <VideoCardItem key={v.bvid} video={v} />
                ))}
              </div>
              <Pagination
                page={page}
                hasMore={hasMore}
                loading={contentLoading}
                onChange={(p) => {
                  setPage(p)
                  void loadContent(activeId, p)
                }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
