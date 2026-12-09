/**
 * 动态详情页：展示动态内容 + 评论区（type=17）
 */
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { DynamicItem } from '../../../shared/types'
import { Comments } from '../components/Comments'
import { ErrorState, Spinner } from '../components/ui'
import { avatarUrl, formatCount, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import styles from './DynamicDetail.module.css'

export function DynamicDetailPage(): JSX.Element {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [item, setItem] = useState<DynamicItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const res = await window.bili.dynamicDetail(id)
        if (cancelled) return
        if (!res.ok || !res.data) throw new Error(res.ok ? '动态不存在' : res.error)
        setItem(res.data)
      } catch (err) {
        if (!cancelled) setError((err as Error).message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [id])

  if (loading) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={30} />
      </div>
    )
  }

  if (error || !item) {
    return <ErrorState message={error || '动态不存在'} onRetry={() => navigate(-1)} />
  }

  return (
    <div className={styles.page}>
      <button className={styles.backBtn} onClick={() => navigate(-1)}>
        ← 返回
      </button>

      <div className={styles.card}>
        <div className={styles.head}>
          <img
            className={styles.avatar}
            src={avatarUrl(item.author.face, 96)}
            alt={item.author.name}
            onClick={() => navigate(`/up/${item.author.mid}`)}
          />
          <div className={styles.headInfo}>
            <span className={styles.name} onClick={() => navigate(`/up/${item.author.mid}`)}>
              {item.author.name}
            </span>
            <span className={styles.time}>{formatRelativeTime(item.pubTime)}</span>
          </div>
        </div>

        {item.text && <p className={`${styles.text} selectable`}>{item.text}</p>}

        {item.video && (
          <div className={styles.videoCard} onClick={() => navigate(`/video/${item.video!.bvid}`)}>
            <div className={styles.videoCover}>
              <img src={imageUrl(item.video.cover, 480)} alt={item.video.title} />
              {item.video.duration && <span className={styles.duration}>{item.video.duration}</span>}
            </div>
            <div className={styles.videoInfo}>
              <div className={styles.videoTitle}>{item.video.title}</div>
              <div className={styles.videoMeta}>
                ▶ {formatCount(item.video.play)} · 💬 {formatCount(item.video.danmaku)}
              </div>
            </div>
          </div>
        )}

        {item.images.length > 0 && (
          <div className={styles.images}>
            {item.images.map((src, i) => (
              <img key={i} src={imageUrl(src, 600)} alt="" loading="lazy" />
            ))}
          </div>
        )}

        <div className={styles.statRow}>
          <span>💬 {formatCount(item.stat.comment)}</span>
          <span>🔁 {formatCount(item.stat.forward)}</span>
          <span>👍 {formatCount(item.stat.like)}</span>
        </div>
      </div>

      {/*
        评论区参数说明：
        - 视频动态（DYNAMIC_TYPE_AV）：basic.comment_id_str 是视频 aid，comment_type=1
        - 纯文字/图文动态：comment_type=17，oid 用 comment_id_str
        这里直接采用接口返回的 comment_type/comment_id_str，避免写死 17 导致「啥都木有」
      */}
      <Comments
        aid={Number(item.commentOid ?? item.id)}
        oidStr={item.commentOid ?? item.id}
        upperMid={item.author.mid}
        type={item.commentType ?? 17}
      />
    </div>
  )
}
