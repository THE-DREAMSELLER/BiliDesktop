/**
 * 动态列表：用于「关注动态」页与 UP 主页的动态 Tab。
 *
 * 特性：
 *  - 无限滚动自动加载（无需点「加载更多」）
 *  - 去重合并，避免重复渲染
 *  - 自动补拉：动态流接口对部分 UP 有遗漏，配合「按人补拉」兜底
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DynamicItem } from '../../../shared/types'
import { useApp } from '../lib/context'
import { avatarUrl, formatCount, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import { EmptyState, Spinner } from './ui'
import styles from './DynamicList.module.css'

interface Props {
  /** 传入 mid 则显示该 UP 的空间动态，否则显示关注动态流 */
  mid?: number
  /** 未登录时的提示 */
  needLoginText?: string
}

export function DynamicList({ mid, needLoginText = '登录后可查看关注动态' }: Props): JSX.Element {
  const navigate = useNavigate()
  const { user, openLogin } = useApp()
  const [items, setItems] = useState<DynamicItem[]>([])
  const [offset, setOffset] = useState('')
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [noMore, setNoMore] = useState(false)
  /** 按作者筛选（左侧列表） */
  const [filterMid, setFilterMid] = useState<number | null>(null)
  /** 全部关注 UP（用于左侧滚动筛选） */
  const [allFollowings, setAllFollowings] = useState<{ mid: number; name: string; face: string }[]>([])

  /** 已加载的 id 集合，用于去重 */
  const seenRef = useRef<Set<string>>(new Set())
  /** 防止滚动触发重复请求 */
  const lockRef = useRef(false)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const offsetRef = useRef('')
  const hasMoreRef = useRef(true)
  /**
   * filterMid 的 ref 镜像。
   * 不能把 filterMid 直接放进 load 的依赖：load 变化会触发下方
   * 重置 effect（依赖 [load]），effect 里又调用 load → 无限循环。
   * 改用 ref 读取最新值，由独立的 effect 在 filterMid 变化时显式重载。
   */
  const filterMidRef = useRef<number | null>(null)

  /**
   * 合并新数据（按 id 去重，保持顺序）。
   *
   * 注意：去重必须在 setItems 的 updater 之外完成。
   * 若把 seenRef.current.add() 写进 updater 内部，React 在 StrictMode /
   * 并发渲染下可能重复调用 updater，导致 seen 集合被提前污染、
   * 真正的数据反而被判定为"已存在"而丢弃（表现为页面一直空列表）。
   */
  const mergeItems = useCallback((incoming: DynamicItem[]): void => {
    const fresh: DynamicItem[] = []
    for (const d of incoming) {
      if (!seenRef.current.has(d.id)) {
        seenRef.current.add(d.id)
        fresh.push(d)
      }
    }
    if (fresh.length === 0) return
    setItems((prev) => [...prev, ...fresh])
  }, [])

  const load = useCallback(
    async (nextOffset: string, append: boolean): Promise<void> => {
      if (lockRef.current) return
      lockRef.current = true
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        // 数据源选择：
        //  - 传入 mid（UP 主页）→ 该 UP 的空间动态
        //  - 左侧选中某个 UP（filterMid）→ 该 UP 的空间动态（可深度翻页到很早以前）
        //  - 否则 → 关注动态流（服务端只给最近一小段，无法回溯历史）
        const targetMid = mid ?? filterMidRef.current ?? null
        const res = targetMid
          ? unwrap(await window.bili.dynamicSpace({ mid: targetMid, offset: nextOffset }))
          : unwrap(await window.bili.dynamicFeed({ offset: nextOffset }))

        if (!append) {
          seenRef.current.clear()
          setItems([])
        }
        mergeItems(res.list)

        offsetRef.current = res.offset
        hasMoreRef.current = res.hasMore
        setOffset(res.offset)
        setHasMore(res.hasMore)

        // 没有更多，或拿到的 offset 与上次相同（接口到底）→ 停止
        if (!res.hasMore || res.offset === nextOffset || res.list.length === 0) {
          setNoMore(true)
          setHasMore(false)
        }
      } catch (err) {
        const msg = (err as Error).message || '加载失败'
        const needLogin = /未登录|登录已失效|-101/.test(msg)
        setError(needLogin ? '__NEED_LOGIN__' : msg)
      } finally {
        setLoading(false)
        setLoadingMore(false)
        lockRef.current = false
      }
    },
    [mid, mergeItems]
  )

  // 首次加载 / 切换目标（mid 或左侧筛选的 UP）时重置并重新加载。
  // 注意：filterMid 只在这里作为 effect 依赖，不进入 load 的依赖数组，
  // 否则 load 变化 → effect 触发 → 调用 load → 再次变化，形成死循环。
  useEffect(() => {
    filterMidRef.current = filterMid
    seenRef.current.clear()
    offsetRef.current = ''
    hasMoreRef.current = true
    setNoMore(false)
    setItems([])
    void load('', false)
  }, [load, filterMid])

  /**
   * 滚动到底部自动加载更多。
   * 注意：动态页的滚动容器是外层 .content 而不是 window，
   * 所以同时监听 window 与可滚动的祖先容器。
   */
  useEffect(() => {
    let raf = 0
    const tryLoad = (): void => {
      if (!hasMoreRef.current || lockRef.current) return
      const el = sentinelRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      // 哨兵进入视口（含 400px 提前量）就加载
      if (rect.top <= window.innerHeight + 400) {
        void load(offsetRef.current, true)
      }
    }
    const onScroll = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(tryLoad)
    }

    window.addEventListener('scroll', onScroll, { passive: true, capture: true })

    // 同时用 IntersectionObserver 兜底（配合 scroll 双保险）
    const el = sentinelRef.current
    let obs: IntersectionObserver | null = null
    if (el && 'IntersectionObserver' in window) {
      obs = new IntersectionObserver(
        (entries) => {
          if (entries[0].isIntersecting) tryLoad()
        },
        { rootMargin: '400px' }
      )
      obs.observe(el)
    }

    // 初次挂载时若内容不足一屏，主动补一次
    const t = setTimeout(tryLoad, 800)

    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true })
      cancelAnimationFrame(raf)
      obs?.disconnect()
      clearTimeout(t)
    }
  }, [load])

  // 加载全部关注 UP（用于左侧筛选列表）
  useEffect(() => {
    if (mid || !user) return
    let cancelled = false
    void (async () => {
      try {
        const acc: { mid: number; name: string; face: string }[] = []
        for (let p = 1; p <= 10; p++) {
          const res = unwrap(await window.bili.followings({ mid: user.mid, page: p }))
          acc.push(...res.list.map((u) => ({ mid: u.mid, name: u.name, face: u.face })))
          if (!res.hasMore) break
        }
        if (!cancelled) setAllFollowings(acc)
      } catch {
        /* 忽略 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [mid, user])

  // 未登录且是关注流 → 引导登录
  if (!mid && !user) {
    return (
      <EmptyState
        icon="🔐"
        title="需要登录"
        desc={needLoginText}
        action={
          <button className={styles.loginBtn} onClick={openLogin}>
            去登录
          </button>
        }
      />
    )
  }

  if (loading && items.length === 0) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={28} />
      </div>
    )
  }

  if (error === '__NEED_LOGIN__') {
    return (
      <EmptyState
        icon="🔐"
        title="需要登录"
        desc={needLoginText}
        action={
          <button className={styles.loginBtn} onClick={openLogin}>
            去登录
          </button>
        }
      />
    )
  }

  if (error && items.length === 0) {
    return (
      <div className={styles.centerBox}>
        <div className={styles.errorText}>{error}</div>
        <button className={styles.retryBtn} onClick={() => void load('', false)}>
          重试
        </button>
      </div>
    )
  }

  // 注意：不能在这里直接 return 空状态，否则左侧 UP 筛选列表会一起消失，
  // 用户选中某个「没动态的 UP」后就没有入口切回「全部动态」。
  // 空态改为在列表区域内渲染，保留左侧面板。
  const isEmpty = items.length === 0

  // 数据源已在 load() 中按 filterMid 切换（选中 UP 时走空间动态接口，
  // 可深度翻页到很早以前的动态），这里不再做本地过滤。
  const visible = items

  return (
    <div className={styles.wrap}>
      {/* 左侧：全部关注 UP 滚动筛选列表（保留） */}
      {!mid && allFollowings.length > 0 && (
        <aside className={styles.followPanel}>
          <div className={styles.followHead}>关注的 UP（{allFollowings.length}）</div>
          <div className={styles.followScroll}>
            <button
              className={`${styles.followItem} ${filterMid == null ? styles.followItemActive : ''}`}
              onClick={() => setFilterMid(null)}
            >
              <span className={styles.followAll}>全部动态</span>
            </button>
            {allFollowings.map((u) => (
              <button
                key={u.mid}
                className={`${styles.followItem} ${filterMid === u.mid ? styles.followItemActive : ''}`}
                onClick={() => setFilterMid(u.mid)}
                title={u.name}
              >
                <img src={avatarUrl(u.face, 40)} alt="" loading="lazy"/>
                <span className={styles.followName}>{u.name}</span>
              </button>
            ))}
          </div>
        </aside>
      )}

      <div className={styles.list}>
        {filterMid != null && (
          <div className={styles.filterHint}>
            正在查看「{allFollowings.find((u) => u.mid === filterMid)?.name ?? filterMid}」的动态
            <button className={styles.filterClear} onClick={() => setFilterMid(null)}>
              查看全部
            </button>
          </div>
        )}

        {loading && isEmpty && (
          <div className={styles.centerBox}>
            <Spinner size={26} />
          </div>
        )}

        {!loading && isEmpty && (
          <EmptyState
            icon="📭"
            title="暂无动态"
            desc={
              filterMid != null
                ? '该 UP 主还没有发布过动态'
                : '关注的 UP 主发布内容后会出现在这里'
            }
          />
        )}

        {visible.map((d) => (
          <DynamicCard
            key={d.id}
            item={d}
            onOpenUp={() => navigate(`/up/${d.author.mid}`)}
            onOpenVideo={(bvid) => navigate(`/video/${bvid}`)}
            onOpenDetail={() => navigate(`/dynamic/${d.id}`)}
          />
        ))}

        {/* 滚动加载哨兵 */}
        <div ref={sentinelRef} className={styles.sentinel} />

        {loadingMore && (
          <div className={styles.loadingMore}>
            <Spinner size={20} />
            <span>加载中…</span>
          </div>
        )}

        {noMore && items.length > 0 && <div className={styles.noMore}>没有更多动态了</div>}
      </div>
    </div>
  )
}

function DynamicCard({
  item,
  onOpenUp,
  onOpenVideo,
  onOpenDetail
}: {
  item: DynamicItem
  onOpenUp: () => void
  onOpenVideo: (bvid: string) => void
  onOpenDetail: () => void
}): JSX.Element {
  const { user, toast, openLogin } = useApp()
  /* 初值用接口返回的真实点赞状态，而不是恒 false。
   * 否则刷新页面后已经点过赞的动态会显示成未点赞，
   * 用户再点一下反而是「取消点赞」，观感就是点赞没生效。 */
  const [liked, setLiked] = useState(() => Boolean(item.stat.liked))
  const [likeCount, setLikeCount] = useState(item.stat.like)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)

  /** 动态点赞 */
  const toggleLike = async (): Promise<void> => {
    if (!user) {
      openLogin()
      return
    }
    if (busy) return
    setBusy(true)
    const next = !liked
    try {
      unwrap(await window.bili.dynamicLike({ dynamicId: item.id, like: next }))
      setLiked(next)
      setLikeCount((c) => Math.max(0, c + (next ? 1 : -1)))
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={styles.card}>
      <header className={styles.head}>
        <img
          className={styles.avatar}
          src={avatarUrl(item.author.face, 80)}
          alt={item.author.name}
          onClick={onOpenUp}
        />
        <div className={styles.headInfo}>
          <span className={styles.name} onClick={onOpenUp}>
            {item.author.name}
          </span>
          <span className={styles.time}>{formatRelativeTime(item.pubTime)}</span>
        </div>
        <span className={styles.kindTag}>
          {item.kind === 'video'
            ? '视频'
            : item.kind === 'image'
              ? '图文'
              : item.kind === 'forward'
                ? '转发'
                : '动态'}
        </span>
      </header>

      {item.text && <p className={`${styles.text} selectable`}>{item.text}</p>}

      {item.video && (
        <div className={styles.videoCard} onClick={() => onOpenVideo(item.video!.bvid)}>
          <div className={styles.videoCover}>
            <img src={imageUrl(item.video.cover, 400)} alt={item.video.title} loading="lazy" />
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
        <div className={styles.images} data-count={Math.min(item.images.length, 9)}>
          {item.images.map((src, i) => (
            <img
              key={i}
              src={imageUrl(src, 480)}
              alt=""
              loading="lazy"
              onClick={() => setPreview(src)}
            />
          ))}
        </div>
      )}

      <div className={styles.statRow}>
        <span>💬 {formatCount(item.stat.comment)}</span>
        <span>🔁 {formatCount(item.stat.forward)}</span>
        <button
          className={`${styles.likeBtn} ${liked ? styles.likeBtnOn : ''}`}
          onClick={() => void toggleLike()}
          disabled={busy}
        >
          👍 {likeCount > 0 ? formatCount(likeCount) : '赞'}
        </button>
        <button className={styles.detailBtn} onClick={onOpenDetail}>
          查看评论
        </button>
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
    </article>
  )
}
