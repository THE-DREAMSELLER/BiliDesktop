/**
 * 稍后再看
 */
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import styles from './UserPages.module.css'

export function ToViewPage(): JSX.Element {
  const { toast } = useApp()
  const navigate = useNavigate()
  const [videos, setVideos] = useState<VideoCard[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const list = unwrap(await window.bili.toView())
      setVideos(list)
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
      toast('已移除', 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  if (loading) {
    return (
      <div className={styles.loadingBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error) return <ErrorState message={error} onRetry={load} />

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
