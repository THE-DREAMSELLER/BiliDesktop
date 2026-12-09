/**
 * 我的收藏：左侧收藏夹列表，右侧内容
 */
import { useCallback, useEffect, useState } from 'react'
import type { FavFolder, VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, GridSkeleton, Pagination, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { formatCount, unwrap } from '../lib/format'
import styles from './UserPages.module.css'

export function FavoritesPage(): JSX.Element {
  const { toast } = useApp()
  const [folders, setFolders] = useState<FavFolder[]>([])
  const [activeId, setActiveId] = useState<number>(0)
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [foldersLoading, setFoldersLoading] = useState(true)
  const [contentLoading, setContentLoading] = useState(false)
  /** 隐私设置同步中（含回读校验，需数百毫秒） */
  const [privacyBusy, setPrivacyBusy] = useState(false)
  const [error, setError] = useState('')
  /** 收藏夹「内容」加载失败（与「收藏夹为空」严格区分） */
  const [contentError, setContentError] = useState('')

  const loadFolders = useCallback(async (): Promise<void> => {
    setFoldersLoading(true)
    setError('')
    try {
      const list = unwrap(await window.bili.favFolders())
      setFolders(list)
      // 只在「还没有选中项」或「选中的收藏夹已不存在」时才自动选第一个。
      // 之前每次刷新都无条件 setActiveId(list[0].id)，导致切换隐私后
      // 界面跳回第一个收藏夹，用户看不到刚改的那个。
      setActiveId((prev) => {
        if (prev && list.some((f) => f.id === prev)) return prev
        return list.length > 0 ? list[0].id : 0
      })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setFoldersLoading(false)
    }
  }, [])

  const loadContent = useCallback(async (mediaId: number, p: number): Promise<void> => {
    if (!mediaId) return
    setContentLoading(true)
    setContentError('')
    try {
      const res = unwrap(await window.bili.favContent({ mediaId, page: p }))
      setVideos(res.list)
      setHasMore(res.hasMore)
    } catch (err) {
      /* 内容加载失败必须与「收藏夹是空的」区分开。
       * 原实现把错误写进通用的 error，而错误 UI 只在 folders 为空时渲染，
       * 于是 folders 非空时直接落到「收藏夹是空的」空态 ——
       * 网络抖动/风控（-412）时用户会以为自己的收藏丢了。 */
      setContentError((err as Error).message || '加载失败')
      setVideos([])
    } finally {
      setContentLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadFolders()
  }, [loadFolders])

  useEffect(() => {
    if (activeId) void loadContent(activeId, 1)
  }, [activeId, loadContent])

  if (foldersLoading) {
    return (
      <div className={styles.loadingBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error && folders.length === 0) {
    return <ErrorState message={error} onRetry={loadFolders} />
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
                    toast(actual === 1 ? '已设为私密' : '已设为公开', 'success')
                  } catch (err) {
                    toast((err as Error).message, 'error')
                    // 失败后重新拉取，确保显示与官方一致
                    await loadFolders()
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

          {contentLoading ? (
            /* 用骨架屏而不是转圈：与首页/热门/搜索保持一致，
             * 骨架屏能让用户预判布局，感知上比 Spinner 更快。 */
            <GridSkeleton count={8} />
          ) : contentError ? (
            /* 加载失败 ≠ 收藏夹为空。给出原因和重试入口，
             * 避免用户误以为自己的收藏丢了。 */
            <ErrorState
              message={`收藏内容加载失败：${contentError}`}
              onRetry={() => void loadContent(activeId, page)}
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
