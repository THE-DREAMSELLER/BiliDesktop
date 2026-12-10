/**
 * 搜索结果页：视频 / 用户两种类型
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { SearchLive, SearchUser, SearchVideo } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { EmptyState, ErrorState, GridSkeleton, Pagination } from '../components/ui'
import { useApp } from '../lib/context'
import { applyBlockFilter, buildRule } from '../lib/blocklist'
import { avatarUrl, formatCount, imageUrl, unwrap } from '../lib/format'
import { addSearchHistory } from '../lib/searchHistory'
import styles from './Search.module.css'

type SearchTab = 'video' | 'user' | 'live'

/** 视频搜索排序（对应 B 站 order 参数） */
const ORDER_OPTIONS: { key: string; label: string }[] = [
  { key: 'totalrank', label: '综合' },
  { key: 'click', label: '播放最多' },
  { key: 'pubdate', label: '最新发布' },
  { key: 'dm', label: '弹幕最多' },
  { key: 'stow', label: '收藏最多' }
]

export function SearchPage(): JSX.Element {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { settings } = useApp()
  const keyword = searchParams.get('keyword') ?? ''
  const [tab, setTab] = useState<SearchTab>('video')
  const [order, setOrder] = useState('totalrank')
  const [page, setPage] = useState(1)

  const [videos, setVideos] = useState<SearchVideo[]>([])
  const [users, setUsers] = useState<SearchUser[]>([])
  const [lives, setLives] = useState<SearchLive[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const rule = useMemo(() => buildRule(settings), [settings])
  const visibleVideos = useMemo(() => applyBlockFilter(videos, rule), [videos, rule])

  const search = useCallback(
    async (type: SearchTab, p: number, ord: string): Promise<void> => {
      if (!keyword) return
      setLoading(true)
      setError('')
      try {
        if (type === 'video') {
          const res = unwrap(
            await window.bili.search<SearchVideo>({ keyword, page: p, type: 'video', order: ord })
          )
          setVideos(res.list)
          setHasMore(res.hasMore)
        } else if (type === 'live') {
          const res = unwrap(
            await window.bili.search<SearchLive>({ keyword, page: p, type: 'live' })
          )
          setLives(res.list)
          setHasMore(res.hasMore)
        } else {
          const res = unwrap(await window.bili.search<SearchUser>({ keyword, page: p, type: 'user' }))
          setUsers(res.list)
          setHasMore(res.hasMore)
        }
      } catch (err) {
        setError((err as Error).message)
        if (type === 'video') setVideos([])
        else if (type === 'live') setLives([])
        else setUsers([])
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

      {loading ? (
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
      ) : error ? (
        <ErrorState message={error} onRetry={() => search(tab, page, order)} />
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
