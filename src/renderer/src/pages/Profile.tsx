/**
 * 我的主页：个人资料 + 关注列表 / 粉丝列表 + 批量管理。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { FollowUser } from '../../../shared/types'
import { EmptyState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatCount, formatRelativeTime, unwrap } from '../lib/format'
import styles from './Profile.module.css'

type Tab = 'following' | 'followers'
const PAGE_SIZE = 50

export function ProfilePage(): JSX.Element {
  const navigate = useNavigate()
  const { user, userLoading, openLogin, toast } = useApp()

  const [tab, setTab] = useState<Tab>('following')
  const [list, setList] = useState<FollowUser[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')

  /** 选择模式 */
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const [keyword, setKeyword] = useState('')

  const load = useCallback(
    async (targetPage: number, append: boolean): Promise<void> => {
      if (!user) return
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        const fn = tab === 'following' ? window.bili.followings : window.bili.followers
        const res = unwrap(await fn({ mid: user.mid, page: targetPage }))
        setTotal(res.total)
        setHasMore(res.hasMore)
        setList((prev) => {
          if (!append) return res.list
          // 去重合并
          const seen = new Set(prev.map((u) => u.mid))
          return [...prev, ...res.list.filter((u) => !seen.has(u.mid))]
        })
      } catch (err) {
        setError((err as Error).message)
        if (!append) setList([])
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [tab, user]
  )

  // 切换 Tab / 用户变化时重置
  useEffect(() => {
    setPage(1)
    setSelected(new Set())
    setSelectMode(false)
    setKeyword('')
    void load(1, false)
  }, [load])

  /** 滚动到底自动加载 */
  const handleScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget
    if (loadingMore || !hasMore || loading) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 220) {
      const next = page + 1
      setPage(next)
      void load(next, true)
    }
  }

  const toggleSelect = (mid: number): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(mid)) next.delete(mid)
      else next.add(mid)
      return next
    })
  }

  const selectAll = (): void => {
    setSelected(new Set(visible.map((u) => u.mid)))
  }

  const clearSelect = (): void => {
    setSelected(new Set())
  }

  /** 批量取关 */
  const batchUnfollow = async (): Promise<void> => {
    if (selected.size === 0) {
      toast('请先选择要操作的 UP 主', 'info')
      return
    }
    if (!window.confirm(`确定要取消关注选中的 ${selected.size} 个 UP 主吗？`)) return
    setBusy(true)
    try {
      const res = unwrap(await window.bili.followBatch({ mids: [...selected], follow: false }))
      toast(`已取关 ${res.success} 个${res.failed ? `，失败 ${res.failed} 个` : ''}`, 'success')
      setSelected(new Set())
      setPage(1)
      await load(1, false)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 批量关注（在粉丝列表里回关） */
  const batchFollow = async (): Promise<void> => {
    if (selected.size === 0) {
      toast('请先选择要关注的用户', 'info')
      return
    }
    setBusy(true)
    try {
      const res = unwrap(await window.bili.followBatch({ mids: [...selected], follow: true }))
      toast(`已关注 ${res.success} 个${res.failed ? `，失败 ${res.failed} 个` : ''}`, 'success')
      setSelected(new Set())
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  /** 批量移除粉丝 */
  const batchRemoveFans = async (): Promise<void> => {
    if (selected.size === 0) {
      toast('请先选择要移除的粉丝', 'info')
      return
    }
    if (!window.confirm(`确定要移除选中的 ${selected.size} 个粉丝吗？（对方会被移出你的粉丝列表）`)) return
    setBusy(true)
    try {
      const res = unwrap(await window.bili.fansRemove({ mids: [...selected] }))
      toast(`已移除 ${res.success} 个${res.failed ? `，失败 ${res.failed} 个` : ''}`, 'success')
      setSelected(new Set())
      setPage(1)
      await load(1, false)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  // 按关键字过滤（本地筛选已加载的数据）
  const visible = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return list
    return list.filter((u) => u.name.toLowerCase().includes(kw) || String(u.mid).includes(kw))
  }, [list, keyword])

  if (userLoading) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={30} />
      </div>
    )
  }

  if (!user) {
    return (
      <EmptyState
        icon="🔐"
        title="需要登录"
        desc="登录后可查看关注与粉丝列表"
        action={
          <button className={styles.loginBtn} onClick={openLogin}>
            去登录
          </button>
        }
      />
    )
  }

  return (
    <div className={styles.page}>
      {/* ---------- 个人信息卡 ---------- */}
      <div className={styles.profileCard}>
        <img
          className={styles.bigAvatar}
          src={avatarUrl(user.face, 180)}
          alt={user.uname}
          onClick={() => navigate(`/up/${user.mid}`)}
        />
        <div className={styles.profileInfo}>
          <h1 className={styles.userName}>{user.uname}</h1>
          <div className={styles.statLine}>
            <span>
              <strong>{formatCount(user.following ?? 0)}</strong> 关注
            </span>
            <span>
              <strong>{formatCount(user.follower ?? 0)}</strong> 粉丝
            </span>
            {user.level != null && <span className={styles.levelBadge}>LV{user.level}</span>}
          </div>
          {user.sign && <p className={styles.sign}>{user.sign}</p>}
        </div>
        <button className={styles.upSpaceBtn} onClick={() => navigate(`/up/${user.mid}`)}>
          查看投稿
        </button>
      </div>

      {/* ---------- Tab ---------- */}
      <div className={styles.tabs}>
        <button
          className={`${styles.tab} ${tab === 'following' ? styles.tabActive : ''}`}
          onClick={() => setTab('following')}
        >
          我的关注
        </button>
        <button
          className={`${styles.tab} ${tab === 'followers' ? styles.tabActive : ''}`}
          onClick={() => setTab('followers')}
        >
          我的粉丝
        </button>

        <input
          className={styles.search}
          placeholder="搜索昵称或 UID"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />

        <button
          className={`${styles.selectBtn} ${selectMode ? styles.selectBtnOn : ''}`}
          onClick={() => {
            setSelectMode((v) => !v)
            setSelected(new Set())
          }}
        >
          {selectMode ? '退出管理' : '批量管理'}
        </button>
      </div>

      {/* ---------- 已加载统计 ---------- */}
      <div className={styles.metaLine}>
        共 {formatCount(total)} 人，已加载 {list.length} 人
        {keyword && ` · 筛选出 ${visible.length} 人`}
      </div>

      {/* ---------- 批量操作条 ---------- */}
      {selectMode && (
        <div className={styles.actionBar}>
          <button className={styles.smallBtn} onClick={selectAll}>
            全选当前
          </button>
          <button className={styles.smallBtn} onClick={clearSelect}>
            清空
          </button>
          <span className={styles.selectedCount}>已选 {selected.size} 人</span>

          <div className={styles.actionRight}>
            {tab === 'following' ? (
              <button className={styles.dangerBtn} disabled={busy} onClick={() => void batchUnfollow()}>
                {busy ? '处理中…' : '批量取消关注'}
              </button>
            ) : (
              <>
                <button className={styles.primaryBtn} disabled={busy} onClick={() => void batchFollow()}>
                  {busy ? '处理中…' : '批量关注'}
                </button>
                <button className={styles.dangerBtn} disabled={busy} onClick={() => void batchRemoveFans()}>
                  移除粉丝
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* ---------- 列表 ---------- */}
      <div className={styles.listBox} onScroll={handleScroll}>
        {loading ? (
          <div className={styles.centerBox}>
            <Spinner size={26} />
          </div>
        ) : error ? (
          <div className={styles.centerBox}>
            <div className={styles.errorText}>{error}</div>
            <button className={styles.retryBtn} onClick={() => void load(1, false)}>
              重试
            </button>
          </div>
        ) : visible.length === 0 ? (
          <EmptyState
            icon="👥"
            title={keyword ? '没有匹配的用户' : tab === 'following' ? '还没有关注任何人' : '还没有粉丝'}
            desc={keyword ? '试试换个关键字' : ''}
          />
        ) : (
          <>
            {visible.map((u) => (
              <div
                key={u.mid}
                className={`${styles.userRow} ${selected.has(u.mid) ? styles.userRowSelected : ''}`}
                onClick={() => selectMode && toggleSelect(u.mid)}
              >
                {selectMode && (
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={selected.has(u.mid)}
                    onChange={() => toggleSelect(u.mid)}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
                <img
                  className={styles.rowAvatar}
                  src={avatarUrl(u.face, 80)}
                  alt={u.name}
                  onClick={(e) => {
                    if (selectMode) return
                    e.stopPropagation()
                    navigate(`/up/${u.mid}`)
                  }}
                />
                <div className={styles.rowInfo}>
                  <div className={styles.rowName}>
                    {u.name}
                    {u.vip && <span className={styles.vipTag}>大会员</span>}
                    {u.official && <span className={styles.officialTag}>{u.official}</span>}
                  </div>
                  <div className={styles.rowSign}>{u.sign || '这个人很神秘，什么都没写'}</div>
                </div>
                {u.mtime && <span className={styles.rowTime}>{formatRelativeTime(u.mtime)}关注</span>}
                {!selectMode && (
                  <button
                    className={styles.visitBtn}
                    onClick={(e) => {
                      e.stopPropagation()
                      navigate(`/up/${u.mid}`)
                    }}
                  >
                    主页
                  </button>
                )}
              </div>
            ))}

            {loadingMore && (
              <div className={styles.loadingMore}>
                <Spinner size={20} />
                <span>加载中…</span>
              </div>
            )}
            {!hasMore && list.length > 0 && <div className={styles.noMore}>已经到底了</div>}
          </>
        )}
      </div>
    </div>
  )
}
