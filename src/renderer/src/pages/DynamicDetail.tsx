/**
 * 动态详情页：展示动态内容 + 评论区（type=17）
 */
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { DynamicItem } from '../../../shared/types'
import { Comments } from '../components/Comments'
import { ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatCount, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import styles from './DynamicDetail.module.css'

export function DynamicDetailPage(): JSX.Element {
  const { id = '' } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { user, toast, openLogin } = useApp()
  const [item, setItem] = useState<DynamicItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  /* 点赞状态独立管理：详情页原来完全没有点赞入口，
   * 只能退回列表页点 —— 用户进来看完内容想点赞却发现点不了。
   * 这里和列表页用同一套逻辑，初值取接口返回的真实状态。 */
  const [liked, setLiked] = useState(false)
  const [likeCount, setLikeCount] = useState(0)
  const [likeBusy, setLikeBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const res = await window.bili.dynamicDetail(id)
        if (cancelled) return
        if (!res.ok || !res.data) throw new Error(res.ok ? '动态不存在' : res.error)
        setItem(res.data)
        setLiked(Boolean(res.data.stat.liked))
        setLikeCount(res.data.stat.like)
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

  const toggleLike = async (): Promise<void> => {
    if (!user) {
      openLogin()
      return
    }
    if (likeBusy || !item) return
    setLikeBusy(true)
    const next = !liked
    try {
      unwrap(await window.bili.dynamicLike({ dynamicId: item.id, like: next }))
      setLiked(next)
      setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)))
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setLikeBusy(false)
    }
  }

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
              <img src={imageUrl(item.video.cover, 480)} alt={item.video.title} loading="lazy"/>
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
          <button
            className={`${styles.likeBtn} ${liked ? styles.likeBtnOn : ''}`}
            onClick={() => void toggleLike()}
            disabled={likeBusy}
            title={user ? (liked ? '取消点赞' : '点赞') : '登录后可点赞'}
          >
            👍 {likeCount > 0 ? formatCount(likeCount) : '赞'}
          </button>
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
