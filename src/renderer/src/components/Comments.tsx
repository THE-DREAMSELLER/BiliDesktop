/**
 * 视频评论区：热门/最新排序、楼中楼、点赞评论、发表评论
 */
import { useCallback, useEffect, useState } from 'react'
import type { CommentItem } from '../../../shared/types'
import { useApp } from '../lib/context'
import { avatarUrl, formatCount, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import { Spinner } from './ui'
import styles from './Comments.module.css'

interface Props {
  aid: number
  upperMid: number
  /** 点击评论中的时间戳跳转（如 01:23） */
  onSeek?: (seconds: number) => void
  /** 评论区类型：1 视频 / 17 动态，默认 1 */
  type?: number
  /** 超长 oid（动态 id），优先于 aid */
  oidStr?: string
}

export function Comments({ aid, upperMid, onSeek, type = 1, oidStr }: Props): JSX.Element {
  const { user, toast, openLogin } = useApp()
  const [sort, setSort] = useState<1 | 0>(1) // 1=热门（按点赞） 0=最新（按时间）
  const [list, setList] = useState<CommentItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')

  const [input, setInput] = useState('')
  const [posting, setPosting] = useState(false)

  const load = useCallback(
    async (p: number, s: number, append: boolean): Promise<void> => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        const res = unwrap(await window.bili.comments({ aid, oidStr, page: p, sort: s, upperMid, type }))
        setList((prev) => {
          if (!append) return res.list
          // 追加时按 rpid 去重，避免重复/闪烁
          const seen = new Set(prev.map((x) => x.rpid))
          return [...prev, ...res.list.filter((x) => !seen.has(x.rpid))]
        })
        setTotal(res.total)
        setHasMore(res.hasMore)
      } catch (err) {
        setError((err as Error).message)
        if (!append) setList([])
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [aid, upperMid]
  )

  useEffect(() => {
    setPage(1)
    void load(1, sort, false)
  }, [aid, sort, load])

  const submit = async (): Promise<void> => {
    const msg = input.trim()
    if (!msg) return
    if (!user) {
      openLogin()
      return
    }
    setPosting(true)
    try {
      unwrap(await window.bili.postComment({ aid, oidStr, message: msg, type }))
      toast('评论发表成功', 'success')
      setInput('')
      // 重新拉取最新
      setSort(0)
      setPage(1)
      void load(1, 0, false)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setPosting(false)
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <h3 className={styles.title}>
          评论 <span className={styles.count}>{formatCount(total)}</span>
        </h3>
        <div className={styles.sortTabs}>
          <button
            className={`${styles.sortTab} ${sort === 1 ? styles.sortActive : ''}`}
            onClick={() => setSort(1)}
          >
            热门
          </button>
          <button
            className={`${styles.sortTab} ${sort === 0 ? styles.sortActive : ''}`}
            onClick={() => setSort(0)}
          >
            最新
          </button>
        </div>
      </div>

      {/* 发表评论 */}
      <div className={styles.inputBox}>
        {user ? (
          <img className={styles.myAvatar} src={avatarUrl(user.face, 64)} alt={user.uname} />
        ) : (
          <div className={styles.myAvatarPlaceholder}>👤</div>
        )}
        <textarea
          className={styles.input}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onFocus={() => {
            if (!user) {
              openLogin()
            }
          }}
          placeholder={user ? '发一条友善的评论…' : '登录后参与评论'}
          maxLength={1000}
          rows={2}
        />
        <button className={styles.sendBtn} onClick={() => void submit()} disabled={posting || !input.trim()}>
          {posting ? '发送中' : '发布'}
        </button>
      </div>

      {/* 列表 */}
      {loading ? (
        <div className={styles.centerBox}>
          <Spinner size={26} />
        </div>
      ) : error ? (
        <div className={styles.centerBox}>
          <span className={styles.errorText}>{error}</span>
          <button className={styles.retry} onClick={() => load(1, sort, false)}>
            重试
          </button>
        </div>
      ) : list.length === 0 ? (
        <div className={styles.centerBox}>还没有评论，快来抢沙发吧~</div>
      ) : (
        <div className={styles.list}>
          {list.map((c) => (
            <CommentRow key={c.rpid} comment={c} aid={aid} upperMid={upperMid} onSeek={onSeek} type={type} />
          ))}
          {hasMore && (
            <button
              className={styles.loadMore}
              disabled={loadingMore}
              onClick={() => {
                const next = page + 1
                setPage(next)
                void load(next, sort, true)
              }}
            >
              {loadingMore ? '加载中…' : '加载更多评论'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** 单条评论 + 楼中楼 */
function CommentRow({
  comment,
  aid,
  upperMid,
  onSeek,
  type
}: {
  comment: CommentItem
  aid: number
  upperMid: number
  onSeek?: (s: number) => void
  type: number
}): JSX.Element {
  const { user, toast, openLogin } = useApp()
  const [liked, setLiked] = useState(comment.action === 1)
  const [likeCount, setLikeCount] = useState(comment.like)
  const [busy, setBusy] = useState(false)

  const [replies, setReplies] = useState<CommentItem[]>(comment.replies ?? [])
  const [replyOpen, setReplyOpen] = useState(false)
  const [replyLoading, setReplyLoading] = useState(false)
  const [replyPage, setReplyPage] = useState(1)
  /** 楼中楼加载失败提示 */
  const [replyError, setReplyError] = useState('')
  const [preview, setPreview] = useState<string | null>(null)

  const toggleLike = async (): Promise<void> => {
    if (!user) {
      openLogin()
      return
    }
    if (busy) return
    setBusy(true)
    const next = !liked
    try {
      unwrap(await window.bili.likeComment({ aid, rpid: comment.rpid, like: next, type }))
      setLiked(next)
      setLikeCount((c) => c + (next ? 1 : -1))
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  const openReplies = async (): Promise<void> => {
    if (replyOpen) {
      setReplyOpen(false)
      return
    }
    setReplyOpen(true)
    if (replies.length >= Math.min(comment.count, 20)) return
    setReplyLoading(true)
    setReplyError('')
    try {
      const res = unwrap(
        await window.bili.commentReplies({ aid, root: comment.rpid, page: 1, upperMid, type })
      )
      setReplies(res.list)
      setReplyPage(1)
    } catch (err) {
      /* 楼中楼展开失败要给反馈：原来静默忽略，用户点「共 N 条回复」
       * 后看到一片空白，以为没有回复。 */
      setReplyError((err as Error).message || '回复加载失败')
    } finally {
      setReplyLoading(false)
    }
  }

  return (
    <div className={styles.row}>
      <img
        className={styles.avatar}
        src={avatarUrl(comment.member.face, 96)}
        alt={comment.member.name}
      />
      <div className={styles.body}>
        <div className={styles.nameRow}>
          <span className={styles.name}>{comment.member.name}</span>
          <span className={styles.lv}>Lv{comment.member.level}</span>
          {comment.member.isUp && <span className={styles.upBadge}>UP</span>}
        </div>
        <div className={styles.content}>
          <CommentText text={comment.content} onSeek={onSeek} />
        </div>
        {/* 评论附图：点击查看大图 */}
        {comment.pictures && comment.pictures.length > 0 && (
          <div className={styles.commentPics}>
            {comment.pictures.map((p, i) => (
              <img
                key={i}
                src={imageUrl(p, 320)}
                alt=""
                loading="lazy"
                onClick={() => setPreview(p)}
              />
            ))}
          </div>
        )}
        <div className={styles.metaRow}>
          <span>{formatRelativeTime(comment.ctime)}</span>
          <button className={`${styles.action} ${liked ? styles.actionOn : ''}`} onClick={() => void toggleLike()}>
            👍 {likeCount > 0 ? formatCount(likeCount) : '赞'}
          </button>
        </div>

        {/* 楼中楼 */}
        {(comment.count > 0 || replies.length > 0) && (
          <div className={styles.replyBlock}>
            {replyOpen && (
              <div className={styles.replyList}>
                {/* 关键：加载时不要用 loading 覆盖已有列表，否则会整块闪烁 */}
                {replies.map((r) => (
                  <ReplyRow
                    key={r.rpid}
                    reply={r}
                    aid={aid}
                    root={comment.rpid}
                    upperMid={upperMid}
                    type={type}
                    onSeek={onSeek}
                  />
                ))}
                {replyLoading && <div className={styles.replyLoading}>加载中…</div>}
                {!replyLoading && replyError && (
                  <div className={styles.replyError}>
                    {replyError}
                    <button className={styles.replyRetry} onClick={() => void openReplies()}>
                      重试
                    </button>
                  </div>
                )}
                {!replyLoading && !replyError && replies.length < comment.count && (
                  <button
                    className={styles.replyMore}
                    onClick={async () => {
                      if (replyLoading) return
                      const next = replyPage + 1
                      setReplyLoading(true)
                      try {
                        const res = unwrap(
                          await window.bili.commentReplies({
                            aid,
                            root: comment.rpid,
                            page: next,
                            upperMid,
                            type
                          })
                        )
                        setReplies((prev) => {
                          const seen = new Set(prev.map((x) => x.rpid))
                          return [...prev, ...res.list.filter((x) => !seen.has(x.rpid))]
                        })
                        setReplyPage(next)
                      } catch (err) {
                        toast((err as Error).message, 'error')
                      } finally {
                        setReplyLoading(false)
                      }
                    }}
                  >
                    展开更多回复
                  </button>
                )}
              </div>
            )}
            <button className={styles.replyToggle} onClick={() => void openReplies()}>
              {replyOpen ? '收起' : `共 ${comment.count} 条回复`}
              <span className={styles.chevron}>{replyOpen ? '▴' : '▾'}</span>
            </button>
          </div>
        )}
      </div>

      {/* 图片大图预览 */}
      {preview && (
        <div className={styles.imgOverlay} onClick={() => setPreview(null)}>
          <img src={imageUrl(preview, 1600)} alt="" onClick={(e) => e.stopPropagation()} />
          <button
            className={styles.imgClose}
            onClick={(e) => {
              e.stopPropagation()
              setPreview(null)
            }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

/** 楼中楼单条回复：支持点赞、查看大图 */
function ReplyRow({
  reply,
  aid,
  root,
  upperMid,
  type,
  onSeek
}: {
  reply: CommentItem
  aid: number
  root: number
  upperMid: number
  type: number
  onSeek?: (s: number) => void
}): JSX.Element {
  const { user, toast, openLogin } = useApp()
  const [liked, setLiked] = useState(reply.action === 1)
  const [likeCount, setLikeCount] = useState(reply.like)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)

  const toggleLike = async (): Promise<void> => {
    if (!user) {
      openLogin()
      return
    }
    if (busy) return
    setBusy(true)
    const next = !liked
    try {
      unwrap(await window.bili.likeComment({ aid, rpid: reply.rpid, like: next, type }))
      setLiked(next)
      setLikeCount((c) => c + (next ? 1 : -1))
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.replyRow}>
      <img className={styles.replyAvatar} src={avatarUrl(reply.member.face, 64)} alt="" />
      <div className={styles.replyBody}>
        <span className={styles.replyName}>
          {reply.member.name}
          {reply.member.isUp && <span className={styles.upBadge}>UP</span>}
        </span>
        <CommentText text={reply.content} onSeek={onSeek} small />
        {/* 回复里也可能带图 */}
        {reply.pictures && reply.pictures.length > 0 && (
          <div className={styles.replyPics}>
            {reply.pictures.map((p, i) => (
              <img
                key={i}
                src={imageUrl(p, 240)}
                alt=""
                loading="lazy"
                onClick={(e) => {
                  e.stopPropagation()
                  setPreview(p)
                }}
              />
            ))}
          </div>
        )}
        <div className={styles.replyMeta}>
          <span>{formatRelativeTime(reply.ctime)}</span>
          <button
            className={`${styles.replyLike} ${liked ? styles.replyLikeOn : ''}`}
            onClick={() => void toggleLike()}
            disabled={busy}
          >
            👍 {likeCount > 0 ? formatCount(likeCount) : '赞'}
          </button>
        </div>
      </div>

      {preview && (
        <div className={styles.imgOverlay} onClick={() => setPreview(null)}>
          <img src={imageUrl(preview, 1400)} alt="" onClick={(e) => e.stopPropagation()} />
          <button className={styles.imgClose} onClick={() => setPreview(null)}>
            ✕
          </button>
        </div>
      )}
    </div>
  )
}

/** 评论正文：识别时间戳（01:23）可点击跳转 */
function CommentText({
  text,
  onSeek,
  small
}: {
  text: string
  onSeek?: (s: number) => void
  small?: boolean
}): JSX.Element {
  const parts: (string | { time: number; label: string })[] = []
  const re = /(\d{1,2}:\d{2}(?::\d{2})?)/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const segs = m[1].split(':').map(Number)
    const sec = segs.length === 3 ? segs[0] * 3600 + segs[1] * 60 + segs[2] : segs[0] * 60 + segs[1]
    parts.push({ time: sec, label: m[1] })
    last = m.index + m[1].length
  }
  if (last < text.length) parts.push(text.slice(last))

  return (
    <p className={small ? styles.textSmall : styles.text}>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : (
          <button
            key={i}
            className={styles.timeLink}
            onClick={() => onSeek?.(p.time)}
            disabled={!onSeek}
          >
            {p.label}
          </button>
        )
      )}
    </p>
  )
}
