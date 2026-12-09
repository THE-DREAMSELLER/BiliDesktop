/**
 * UP 主主页（客户端内置，不再跳转外部浏览器）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { UpSpace, VideoCard } from '../../../shared/types'
import { VideoCardItem } from '../components/VideoCard'
import { DynamicList } from '../components/DynamicList'
import { DmDialog } from '../components/DmDialog'
import { ErrorState, GridSkeleton, Pagination, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatCount, unwrap } from '../lib/format'
import { scrollContentToTop } from '../lib/useInfiniteScroll'
import styles from './UpSpace.module.css'

type Order = 'pubdate' | 'click' | 'stow'
type Tab = 'video' | 'dynamic'

const ORDERS: { key: Order; label: string }[] = [
  { key: 'pubdate', label: '最新发布' },
  { key: 'click', label: '最多播放' },
  { key: 'stow', label: '最多收藏' }
]

export function UpSpacePage(): JSX.Element {
  const { mid = '0' } = useParams<{ mid: string }>()
  const navigate = useNavigate()
  const { user, toast, openLogin } = useApp()

  const [tab, setTab] = useState<Tab>('video')
  const [following, setFollowing] = useState<boolean | null>(null)
  const [followBusy, setFollowBusy] = useState(false)
  /** 私信弹窗 */
  const [showDm, setShowDm] = useState(false)

  const [info, setInfo] = useState<UpSpace | null>(null)
  const [infoLoading, setInfoLoading] = useState(true)
  const [infoError, setInfoError] = useState('')

  const [videos, setVideos] = useState<VideoCard[]>([])
  const [order, setOrder] = useState<Order>('pubdate')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [degraded, setDegraded] = useState(false)
  const [degradeReason, setDegradeReason] = useState('')

  /* ---------- 稿件搜索 ----------
   * keyword 是「已提交生效」的搜索词，input 是输入框的实时值。
   * 两者分开：用户打字时不应该每个字符都发一次请求，
   * 只在回车 / 点搜索按钮时才把 input 提交为 keyword。
   */
  const [input, setInput] = useState('')
  const [keyword, setKeyword] = useState('')
  /** 搜索结果总数（接口返回的 count；降级路径为 0，用当前页长度兜底） */
  const [searchTotal, setSearchTotal] = useState(0)

  const midNum = Number(mid)

  useEffect(() => {
    let cancelled = false
    setInfoLoading(true)
    setInfoError('')
    void (async () => {
      try {
        const data = unwrap(await window.bili.upInfo(midNum))
        if (!cancelled) setInfo(data)
      } catch (err) {
        if (!cancelled) setInfoError((err as Error).message)
      } finally {
        if (!cancelled) setInfoLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [midNum])

  /* 请求序号：快速连续搜索/翻页时，只让最后一次请求的结果生效。
   * 否则先发的慢请求可能后返回，把新结果覆盖成旧结果
   * （表现为「搜 A 却显示上一次搜 B 的内容」）。 */
  const reqSeqRef = useRef(0)

  const loadVideos = useCallback(
    async (p: number, o: Order, kw: string): Promise<void> => {
      const seq = ++reqSeqRef.current
      setListLoading(true)
      setListError('')
      try {
        const res = unwrap(
          await window.bili.upVideos({
            mid: midNum,
            page: p,
            order: o,
            // 空字符串表示不筛选，主进程会原样传给接口
            keyword: kw
          })
        )
        if (seq !== reqSeqRef.current) return
        setVideos(res.list)
        setHasMore(res.hasMore)
        setDegraded(res.degraded)
        setDegradeReason(res.reason ?? '')
        setSearchTotal(res.page?.total ?? 0)
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        setListError((err as Error).message)
        setVideos([])
        setSearchTotal(0)
      } finally {
        if (seq === reqSeqRef.current) setListLoading(false)
      }
    },
    [midNum]
  )

  useEffect(() => {
    void loadVideos(page, order, keyword)
  }, [page, order, keyword, loadVideos])

  /** 提交搜索：回车或点按钮时调用 */
  const submitSearch = useCallback((): void => {
    const next = input.trim()
    setPage(1)
    // 与当前生效词相同就不重复请求
    if (next === keyword) return
    setKeyword(next)
  }, [input, keyword])

  /** 清空搜索，回到全部投稿 */
  const clearSearch = useCallback((): void => {
    setInput('')
    setPage(1)
    setKeyword('')
  }, [])

  // 关注状态（仅登录时查询）
  useEffect(() => {
    if (!user) {
      setFollowing(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const s = unwrap(await window.bili.followState(midNum))
        if (!cancelled) setFollowing(s.following)
      } catch {
        if (!cancelled) setFollowing(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [midNum, user])

  const toggleFollow = async (): Promise<void> => {
    if (!user) {
      openLogin()
      return
    }
    setFollowBusy(true)
    try {
      const next = !(following ?? false)
      unwrap(await window.bili.setFollow({ mid: midNum, follow: next }))
      setFollowing(next)
      toast(next ? '已关注' : '已取消关注', 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setFollowBusy(false)
    }
  }

  if (infoLoading) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={30} />
      </div>
    )
  }

  if (infoError || !info) {
    return <ErrorState message={infoError || 'UP 主不存在'} onRetry={() => navigate(-1)} />
  }

  return (
    <div className={styles.page}>
      {/* 头部信息 */}
      <div className={styles.header}>
        <img className={styles.avatar} src={avatarUrl(info.face, 200)} alt={info.name} />
        <div className={styles.headerInfo}>
          <div className={styles.nameRow}>
            <h1 className={styles.name}>{info.name}</h1>
            <span className={styles.level}>Lv{info.level}</span>
          </div>
          <div className={styles.stats}>
            <span>
              <b>{formatCount(info.fans)}</b> 粉丝
            </span>
            <span>
              <b>{formatCount(info.archives)}</b> 投稿
            </span>
          </div>
          <p className={styles.sign}>{info.sign || '这个人很神秘，什么都没有写'}</p>
        </div>
        <div className={styles.headActions}>
          <button
            className={`${styles.followBtn} ${following ? styles.followingBtn : ''}`}
            onClick={() => void toggleFollow()}
            disabled={followBusy}
          >
            {following ? '已关注' : '+ 关注'}
          </button>
          <button className={styles.dmBtn} onClick={() => setShowDm(true)} title="发送私信">
            ✉️ 私信
          </button>
          <button
            className={styles.externalBtn}
            onClick={() => void window.bili.window.openExternal(`https://space.bilibili.com/${info.mid}`)}
            title="在浏览器中打开"
          >
            官网 ↗
          </button>
        </div>
      </div>

      {/* 内容切换：投稿 / 动态 */}
      <div className={styles.toolbar}>
        <div className={styles.orderTabs}>
          <button
            className={`${styles.orderTab} ${tab === 'video' ? styles.orderActive : ''}`}
            onClick={() => setTab('video')}
          >
            投稿视频
          </button>
          <button
            className={`${styles.orderTab} ${tab === 'dynamic' ? styles.orderActive : ''}`}
            onClick={() => setTab('dynamic')}
          >
            动态
          </button>
        </div>
        {tab === 'video' && (
          <>
            <div className={styles.orderTabs}>
              {ORDERS.map((o) => (
                <button
                  key={o.key}
                  className={`${styles.orderTab} ${order === o.key ? styles.orderActive : ''}`}
                  onClick={() => {
                    setOrder(o.key)
                    setPage(1)
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className={styles.totalHint}>
              {keyword
                ? `找到 ${formatCount(searchTotal || videos.length)} 个相关稿件`
                : `共 ${formatCount(info.archives)} 个视频`}
            </span>
          </>
        )}
      </div>

      {/* 稿件搜索：只在「投稿视频」页签显示 */}
      {tab === 'video' && (
        <div className={styles.searchRow}>
          <div className={styles.searchBox}>
            <input
              className={styles.searchInput}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // 回车提交搜索；Esc 清空
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitSearch()
                } else if (e.key === 'Escape') {
                  clearSearch()
                }
              }}
              placeholder={`在 ${info.name} 的 ${formatCount(info.archives)} 个投稿中搜索标题…`}
              aria-label="搜索该 UP 主的稿件"
              spellCheck={false}
            />
            {input && (
              <button className={styles.searchClear} onClick={clearSearch} title="清空" aria-label="清空">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            )}
            <button
              className={styles.searchBtn}
              onClick={submitSearch}
              disabled={listLoading}
              title="搜索"
              aria-label="搜索"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
            </button>
          </div>
          {keyword && (
            <div className={styles.searchTip}>
              正在搜索「<b>{keyword}</b>」
              <button className={styles.searchTipClear} onClick={clearSearch}>
                清除
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'dynamic' ? (
        <DynamicList mid={midNum} />
      ) : listLoading ? (
        <GridSkeleton count={10} />
      ) : listError ? (
        <ErrorState message={listError} onRetry={() => loadVideos(page, order, keyword)} />
      ) : videos.length === 0 ? (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>{keyword ? '🔍' : '📭'}</div>
          {keyword ? (
            <>
              <div>
                没有找到包含「<b>{keyword}</b>」的稿件
              </div>
              <div className={styles.degradeHint}>试试更短的关键词，或换个说法</div>
              <button className={styles.emptyBtn} onClick={clearSearch}>
                查看全部投稿
              </button>
            </>
          ) : (
            <>
              <div>暂时无法加载该 UP 主的投稿</div>
              {degradeReason && <div className={styles.degradeHint}>{degradeReason}</div>}
              <button className={styles.emptyBtn} onClick={() => loadVideos(page, order, keyword)}>
                重试
              </button>
            </>
          )}
        </div>
      ) : (
        <>
          {degraded && degradeReason && <div className={styles.degradeBanner}>⚠️ {degradeReason}</div>}
          <div className={styles.grid}>
            {videos.map((v, i) => (
              <VideoCardItem key={v.bvid} video={v} />
            ))}
          </div>
          <Pagination
            page={page}
            hasMore={hasMore}
            loading={listLoading}
            onChange={(p) => {
              setPage(p)
              scrollContentToTop()
            }}
          />
        </>
      )}

      {/* 私信弹窗 */}
      {showDm && info && <DmDialog talkerId={info.mid} name={info.name} onClose={() => setShowDm(false)} />}
    </div>
  )
}
