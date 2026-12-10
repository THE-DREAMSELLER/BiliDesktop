/**
 * 搜索结果页：视频 / 用户两种类型
 *
 * 带缓存：从 UP 主页/视频页返回时不再重新请求，也不会重置回第 1 页。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { SearchLive, SearchUser, SearchVideo } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, GridSkeleton, Pagination } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { avatarUrl, formatCount, imageUrl, unwrap } from '../lib/format'
import { readCache, writeCache } from '../lib/pageCache'
import { addSearchHistory } from '../lib/searchHistory'
import styles from './Search.module.css'

type SearchTab = 'video' | 'user' | 'live'

/** 搜索结果变化慢，5 分钟内复用缓存 */
const CACHE_TTL = 5 * 60 * 1000

/** 视频搜索排序（对应 B 站 order 参数） */
const ORDER_OPTIONS: { key: string; label: string }[] = [
  { key: 'totalrank', label: '综合' },
  { key: 'click', label: '播放最多' },
  { key: 'pubdate', label: '最新发布' },
  { key: 'dm', label: '弹幕最多' },
  { key: 'stow', label: '收藏最多' }
]

/**
 * 一页搜索结果。
 *
 * 三种 tab 的结果放在同一个结构里，缓存键带 tab，各 tab 只填自己的字段，
 * 切 tab 时直接整体换掉三个 state 即可。
 */
interface PageData {
  videos: SearchVideo[]
  users: SearchUser[]
  lives: SearchLive[]
  hasMore: boolean
}

export function SearchPage(): JSX.Element {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { settings } = useApp()
  const keyword = searchParams.get('keyword') ?? ''
  const [tab, setTab] = useState<SearchTab>('video')
  const [order, setOrder] = useState('totalrank')
  const [page, setPage] = useState(1)

  /* 首屏（视频 + 综合排序 + 第 1 页）直接从缓存初始化：
   * 命中时第一帧就有内容，不会闪骨架屏。 */
  const initial = keyword
    ? readCache<PageData>(`search:${keyword}:video:${ORDER_OPTIONS[0].key}:1`, CACHE_TTL)
    : undefined
  const [videos, setVideos] = useState<SearchVideo[]>(initial?.data.videos ?? [])
  const [users, setUsers] = useState<SearchUser[]>(initial?.data.users ?? [])
  const [lives, setLives] = useState<SearchLive[]>(initial?.data.lives ?? [])
  const [hasMore, setHasMore] = useState(initial?.data.hasMore ?? false)
  const [loading, setLoading] = useState(Boolean(keyword) && !initial?.data)
  const [error, setError] = useState('')

  const rule = useMemo(() => buildRule(settings), [settings])
  const visibleVideos = useMemo(() => applyBlockFilter(videos, rule), [videos, rule])

  /**
   * 搜索某一页。
   *
   * @param useCache  是否允许命中缓存（用户点「重试」时传 false 强制刷新）
   */
  const search = useCallback(
    async (type: SearchTab, p: number, ord: string, useCache = true): Promise<void> => {
      if (!keyword) return
      /* 关键词必须参与拼键：不同关键词的结果完全不同，
       * 不带上就会「搜 A 显示上一次搜 B 的内容」。 */
      const key = `search:${keyword}:${type}:${ord}:${p}`
      /* 命中过期缓存时进入静默刷新：旧结果已经上屏，不再切到加载态 */
      let silent = false

      if (useCache) {
        const hit = readCache<PageData>(key, CACHE_TTL)
        if (hit) {
          setVideos(hit.data.videos)
          setUsers(hit.data.users)
          setLives(hit.data.lives)
          setHasMore(hit.data.hasMore)
          setError('')
          /* 数据新鲜 → 直接用，不发请求 */
          if (!hit.stale) {
            setLoading(false)
            return
          }
          /* 数据过期 → 先用旧结果，继续往下走做静默刷新
           * （骨架屏条件里带了「当前 tab 为空」，不会把旧结果顶掉）。 */
          silent = true
        }
      }

      if (!silent) setLoading(true)
      setError('')
      try {
        let data: PageData
        if (type === 'video') {
          const res = unwrap(
            await window.bili.search<SearchVideo>({ keyword, page: p, type: 'video', order: ord })
          )
          data = { videos: res.list, users: [], lives: [], hasMore: res.hasMore }
        } else if (type === 'live') {
          const res = unwrap(
            await window.bili.search<SearchLive>({ keyword, page: p, type: 'live' })
          )
          data = { videos: [], users: [], lives: res.list, hasMore: res.hasMore }
        } else {
          const res = unwrap(await window.bili.search<SearchUser>({ keyword, page: p, type: 'user' }))
          data = { videos: [], users: res.list, lives: [], hasMore: res.hasMore }
        }
        setVideos(data.videos)
        setUsers(data.users)
        setLives(data.lives)
        setHasMore(data.hasMore)
        writeCache(key, data)
      } catch (err) {
        /* 失败时不清空已有结果：旧结果继续展示，错误只在「什么都没得看」时整块接管 */
        setError((err as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [keyword]
  )

  useEffect(() => {
    setPage(1)
    // 记录搜索历史。放在这里而不是只在 SearchBox 里记：
    // 用户也可能通过 URL 直接进入、或从「热门搜索/历史」点击进入，
    // 这些路径同样应该计入历史。
    if (keyword.trim()) addSearchHistory(keyword)
    void search(tab, 1, order)
  }, [tab, keyword, order, search])

  const switchTab = (t: SearchTab): void => {
    if (t === tab) return
    setTab(t)
    setPage(1)
  }

  const changePage = (p: number): void => {
    setPage(p)
    void search(tab, p, order)
  }

  if (!keyword) {
    return <EmptyState icon="🔍" title="请输入关键词" desc="在顶部搜索框输入视频标题或 UP 主名称" />
  }

  /** 当前 tab 是否没有任何可展示的数据：决定骨架屏 / 错误态是否整块接管 */
  const currentEmpty =
    tab === 'video' ? videos.length === 0 : tab === 'live' ? lives.length === 0 : users.length === 0

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h2 className={styles.keyword}>
          搜索结果：<span>{keyword}</span>
        </h2>
        <div className={styles.tabs}>
          <button
            className={`${styles.tab} ${tab === 'video' ? styles.tabActive : ''}`}
            onClick={() => switchTab('video')}
          >
            🎬 视频
          </button>
          <button
            className={`${styles.tab} ${tab === 'user' ? styles.tabActive : ''}`}
            onClick={() => switchTab('user')}
          >
            👤 UP主
          </button>
          <button
            className={`${styles.tab} ${tab === 'live' ? styles.tabActive : ''}`}
            onClick={() => switchTab('live')}
          >
            📺 直播
          </button>
        </div>
      </div>

      {/* 排序（仅视频） */}
      {tab === 'video' && (
        <div className={styles.orderBar}>
          {ORDER_OPTIONS.map((o) => (
            <button
              key={o.key}
              className={`${styles.orderBtn} ${order === o.key ? styles.orderActive : ''}`}
              onClick={() => setOrder(o.key)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}

      {loading && currentEmpty ? (
        tab === 'video' ? (
          <GridSkeleton count={12} />
        ) : tab === 'live' ? (
          <div className={styles.liveGrid}>
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ height: 190, borderRadius: 12 }} />
            ))}
          </div>
        ) : (
          <div className={styles.userSkeleton}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="skeleton" style={{ height: 88, borderRadius: 10 }} />
            ))}
          </div>
        )
      ) : error && currentEmpty ? (
        <ErrorState message={error} onRetry={() => void search(tab, page, order, false)} />
      ) : tab === 'video' ? (
        videos.length === 0 ? (
          <EmptyState icon="😢" title="没有找到相关视频" desc="换个关键词试试吧" />
        ) : (
          <>
            <div className={styles.videoGrid}>
              {visibleVideos.map((v, i) => (
                <VideoCardItem key={v.bvid} video={v} />
              ))}
            </div>
            <Pagination page={page} hasMore={hasMore} loading={loading} onChange={changePage} />
          </>
        )
      ) : tab === 'live' ? (
        lives.length === 0 ? (
          <EmptyState icon="📺" title="没有找到相关直播间" desc="换个关键词试试吧" />
        ) : (
          <>
            <div className={styles.liveGrid}>
              {lives.map((l) => (
                <button
                  key={l.roomId}
                  className={styles.liveCard}
                  onClick={() => navigate(`/live?room=${l.roomId}`)}
                  title={`进入 ${l.uname} 的直播间`}
                >
                  <div className={styles.liveCoverWrap}>
                    <img
                      className={styles.liveCover}
                      src={imageUrl(l.cover, 400)}
                      alt={l.title}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                    <span className={styles.liveTag}>
                      <span className={styles.liveDot} />
                      直播中
                    </span>
                    <span className={styles.liveOnline}>{formatCount(l.online)} 人气</span>
                  </div>
                  <div className={styles.liveBody}>
                    <div className={styles.liveTitle}>{l.title || '无标题'}</div>
                    <div className={styles.liveFoot}>
                      <img
                        className={styles.liveFace}
                        src={avatarUrl(l.face, 48)}
                        alt={l.uname}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                      <span className={styles.liveUname}>{l.uname}</span>
                      {l.cateName && <span className={styles.liveCate}>{l.cateName}</span>}
                    </div>
                  </div>
                </button>
              ))}
            </div>
            <Pagination page={page} hasMore={hasMore} loading={loading} onChange={changePage} />
          </>
        )
      ) : users.length === 0 ? (
        <EmptyState icon="😢" title="没有找到相关 UP 主" desc="换个关键词试试吧" />
      ) : (
        <>
          <div className={styles.userList}>
            {users.map((u) => (
              <div key={u.mid} className={styles.userCard}>
                <img className={styles.avatar} src={avatarUrl(u.upic, 120)} alt={u.uname} />
                <div className={styles.userInfo}>
                  <div className={styles.userTop}>
                    <span className={styles.uname}>{u.uname}</span>
                    <span className={styles.level}>Lv{u.level}</span>
                    {u.isLive > 0 && <span className={styles.liveBadge}>直播中</span>}
                  </div>
                  <div className={styles.userStats}>
                    <span>{formatCount(u.fans)} 粉丝</span>
                    <span>{formatCount(u.videos)} 投稿</span>
                  </div>
                  <div className={styles.usign}>{u.usign || '这个人很神秘，什么都没有写'}</div>
                </div>
                <button
                  className={styles.userAction}
                  onClick={() => navigate(`/up/${u.mid}`)}
                >
                  进入主页
                </button>
              </div>
            ))}
          </div>
          <Pagination page={page} hasMore={hasMore} loading={loading} onChange={changePage} />
        </>
      )}
    </div>
  )
}
