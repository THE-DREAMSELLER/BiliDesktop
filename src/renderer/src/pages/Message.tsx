/**
 * 消息中心：私信 / 回复我的 / @我的 / 收到的赞
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { MsgSession, MsgItem, ReplyMsg, AtMsg, LikeMsg, MsgUnread } from '../../../shared/types'
import { EmptyState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatRelativeTime, unwrap } from '../lib/format'
import styles from './Message.module.css'

type Tab = 'reply' | 'at' | 'like' | 'dm'

/**
 * 按 id 去重并保持顺序。
 * React StrictMode 下 effect 会双执行，同一个 load 可能跑两次，
 * 不去重会出现列表项重复（实测 20 条渲染成 40 行）。
 */
function dedupe<T extends { id: number }>(list: T[]): T[] {
  const seen = new Set<number>()
  const out: T[] = []
  for (const item of list) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

/** 会话按 talkerId 去重 */
function dedupeSessions(list: MsgSession[]): MsgSession[] {
  const seen = new Set<number>()
  const out: MsgSession[] = []
  for (const s of list) {
    if (seen.has(s.talkerId)) continue
    seen.add(s.talkerId)
    out.push(s)
  }
  return out
}

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'reply', label: '回复我的', icon: '💬' },
  { key: 'at', label: '@我的', icon: '📣' },
  { key: 'like', label: '收到的赞', icon: '👍' },
  { key: 'dm', label: '私信', icon: '✉️' }
]

export function MessagePage(): JSX.Element {
  const { user, userLoading, openLogin, toast } = useApp()
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('reply')
  const [unread, setUnread] = useState<MsgUnread>({ reply: 0, at: 0, like: 0, sys: 0, chat: 0 })

  // 列表数据
  const [replyList, setReplyList] = useState<ReplyMsg[]>([])
  const [atList, setAtList] = useState<AtMsg[]>([])
  const [likeList, setLikeList] = useState<LikeMsg[]>([])
  const [sessions, setSessions] = useState<MsgSession[]>([])

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  /** 私信会话翻页游标：当前已加载会话里最小的 session_ts（微秒） */
  const sessionsEndTsRef = useRef<number>(0)

  // 私信会话
  const [activeTalker, setActiveTalker] = useState<MsgSession | null>(null)
  const [history, setHistory] = useState<MsgItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const chatBoxRef = useRef<HTMLDivElement>(null)
  /** 已加载消息里最小的 seqno，用作下一页的 end_seqno 游标 */
  const minSeqnoRef = useRef<number>(0)

  /** 加载未读数 */
  const loadUnread = useCallback(async (): Promise<void> => {
    try {
      const u = unwrap(await window.bili.msgUnread())
      setUnread(u)
    } catch {
      /* 忽略 */
    }
  }, [])

  /** 按 Tab 加载第一页 */
  const load = useCallback(
    async (targetTab: Tab, targetPage: number, append: boolean): Promise<void> => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError('')
      try {
        if (targetTab === 'reply') {
          const res = unwrap(await window.bili.msgReply({ page: targetPage }))
          // 用 Map 按 id 去重，避免 StrictMode 双执行导致重复
          setReplyList((prev) => dedupe(append ? [...prev, ...res.list] : res.list))
          setHasMore(res.hasMore)
        } else if (targetTab === 'at') {
          const res = unwrap(await window.bili.msgAt({ page: targetPage }))
          setAtList((prev) => dedupe(append ? [...prev, ...res.list] : res.list))
          setHasMore(res.hasMore)
        } else if (targetTab === 'like') {
          const res = unwrap(await window.bili.msgLike({ page: targetPage }))
          setLikeList((prev) => dedupe(append ? [...prev, ...res.list] : res.list))
          setHasMore(res.hasMore)
        } else {
          const res = unwrap(
            await window.bili.msgSessions(
              append && sessionsEndTsRef.current
                ? { page: targetPage, endTs: sessionsEndTsRef.current }
                : { page: targetPage }
            )
          )
          setSessions((prev) => dedupeSessions(append ? [...prev, ...res.list] : res.list))
          setHasMore(res.hasMore)
          // 记录本批最小的 sessionTs 作为下一次翻页的 end_ts 游标
          const tsList = res.list.map((s) => s.sessionTs ?? 0).filter((n) => n > 0)
          if (tsList.length) sessionsEndTsRef.current = Math.min(...tsList)
        }
      } catch (err) {
        const msg = (err as Error).message || '加载失败'
        setError(/未登录|-101/.test(msg) ? '__NEED_LOGIN__' : msg)
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    []
  )

  useEffect(() => {
    if (!user) return
    setPage(1)
    sessionsEndTsRef.current = 0
    void load(tab, 1, false)
    void loadUnread()
  }, [tab, user, load, loadUnread])

  /** 打开私信会话 */
  const openChat = async (session: MsgSession): Promise<void> => {
    setActiveTalker(session)
    setHistoryLoading(true)
    setDraft('')
    minSeqnoRef.current = 0
    try {
      const res = unwrap(await window.bili.msgHistory({ talkerId: session.talkerId }))
      setHistory(res.list)
      setHistoryHasMore(res.hasMore)
      // 记录最小 seqno 供翻页使用
      const seqs = res.list.map((m) => m.seqno ?? 0).filter((n) => n > 0)
      minSeqnoRef.current = seqs.length ? Math.min(...seqs) : 0
      // 清掉未读标记
      setSessions((prev) =>
        prev.map((s) => (s.talkerId === session.talkerId ? { ...s, unread: 0 } : s))
      )
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setHistoryLoading(false)
    }
  }

  /**
   * 私信聊天窗口向上滚动加载更早的消息。
   * 接口用 end_seqno 作为游标，实测有效（每页 30 条、无重叠）。
   */
  const loadEarlierHistory = async (): Promise<void> => {
    if (!activeTalker || historyLoadingMore || !historyHasMore) return
    if (!minSeqnoRef.current) return
    setHistoryLoadingMore(true)
    const box = chatBoxRef.current
    const prevHeight = box?.scrollHeight ?? 0
    try {
      const res = unwrap(
        await window.bili.msgHistory({
          talkerId: activeTalker.talkerId,
          endSeqno: minSeqnoRef.current
        })
      )
      if (res.list.length === 0) {
        setHistoryHasMore(false)
        return
      }
      setHistory((prev) => [...res.list, ...prev])
      setHistoryHasMore(res.hasMore)
      const seqs = res.list.map((m) => m.seqno ?? 0).filter((n) => n > 0)
      if (seqs.length) minSeqnoRef.current = Math.min(...seqs)
      // 保持滚动位置不跳动（追加在上方时补偿高度差）
      requestAnimationFrame(() => {
        if (box) box.scrollTop = box.scrollHeight - prevHeight
      })
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setHistoryLoadingMore(false)
    }
  }

  /** 聊天窗口滚动：接近顶部时加载更早消息 */
  const onChatScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    if (e.currentTarget.scrollTop < 80) void loadEarlierHistory()
  }

  // 滚动到最新
  useEffect(() => {
    if (activeTalker) chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [history, activeTalker])

  /** 发送私信 */
  const sendDm = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || !activeTalker || sending) return
    setSending(true)
    try {
      unwrap(await window.bili.msgSend({ talkerId: activeTalker.talkerId, text }))
      setDraft('')
      // 本地回显
      setHistory((prev) => [
        ...prev,
        {
          id: `local_${Date.now()}`,
          text,
          ctime: Math.floor(Date.now() / 1000),
          isSelf: true,
          senderMid: user?.mid ?? 0
        }
      ])
      // 同步更新会话列表最后一条
      setSessions((prev) =>
        prev.map((s) =>
          s.talkerId === activeTalker.talkerId
            ? { ...s, lastText: text, lastTs: Math.floor(Date.now() / 1000) }
            : s
        )
      )
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setSending(false)
    }
  }

  /** 滚动到底加载更多 */
  const onScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget
    if (loadingMore || !hasMore || loading) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) {
      const next = page + 1
      setPage(next)
      void load(tab, next, true)
    }
  }

  /**
   * 跳转到对应内容。
   *
   * oid 现在是 item.subject_id（内容 id）：
   *  - businessId 1（视频）：subject_id 是 aid
   *  - businessId 11/17（动态）：subject_id 是动态 id
   *  - businessId 12（专栏）：cv 号
   * 优先用接口返回的 uri（已带 BV 号），避免 aid→BV 转换。
   */
  const jumpTo = (businessId: number, oid: number, targetId?: number, uri?: string): void => {
    // 优先用 uri 直接跳转（uri 里已包含 BV 号）
    const bvMatch = uri?.match(/\/video\/(BV[\w]+)/)
    if (bvMatch) {
      const hash = targetId ? `#reply${targetId}` : ''
      navigate(`/video/${bvMatch[1]}${hash}`)
      return
    }
    if (businessId === 1) {
      if (oid) navigate(targetId ? `/video/av${oid}#reply${targetId}` : `/video/av${oid}`)
    } else if (businessId === 11 || businessId === 17) {
      if (oid) navigate(`/dynamic/${oid}`)
    } else if (businessId === 12) {
      if (oid) navigate(`/video/av${oid}`)
    }
  }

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
        desc="登录后可查看消息"
        action={
          <button className={styles.loginBtn} onClick={openLogin}>
            去登录
          </button>
        }
      />
    )
  }

  /* ---------- 私信对话视图 ---------- */
  if (activeTalker) {
    return (
      <div className={styles.chatPage}>
        <header className={styles.chatHeader}>
          <button className={styles.chatBack} onClick={() => setActiveTalker(null)}>
            ← 返回
          </button>
          <img className={styles.chatAvatar} src={avatarUrl(activeTalker.face, 80)} alt="" />
          <div className={styles.chatHeadInfo}>
            <span className={styles.chatName}>{activeTalker.name}</span>
            <span className={styles.chatSub}>UID {activeTalker.talkerId}</span>
          </div>
          <button
            className={styles.chatVisit}
            onClick={() => navigate(`/up/${activeTalker.talkerId}`)}
          >
            查看主页
          </button>
        </header>

        <div className={styles.chatBody} ref={chatBoxRef} onScroll={onChatScroll}>
          {historyLoading ? (
            <div className={styles.centerBox}>
              <Spinner size={26} />
            </div>
          ) : history.length === 0 ? (
            <div className={styles.chatEmpty}>还没有聊天记录，打个招呼吧</div>
          ) : (
            <>
              {historyLoadingMore && (
                <div className={styles.chatLoadingMore}>
                  <Spinner size={16} />
                  <span>加载更早的消息…</span>
                </div>
              )}
              {!historyHasMore && <div className={styles.chatNoMore}>没有更早的消息了</div>}
              {history.map((m) => (
                <div
                  key={m.id}
                  className={`${styles.bubbleRow} ${m.isSelf ? styles.bubbleSelf : ''}`}
                >
                  {!m.isSelf && (
                    <img className={styles.bubbleAvatar} src={avatarUrl(activeTalker.face, 64)} alt="" />
                  )}
                  <div className={styles.bubbleWrap}>
                    <div className={`${styles.bubble} ${m.isSelf ? styles.bubbleMine : ''}`}>
                      {m.text}
                    </div>
                    <span className={styles.bubbleTime}>{formatRelativeTime(m.ctime)}</span>
                  </div>
                  {m.isSelf && (
                    <img className={styles.bubbleAvatar} src={avatarUrl(user.face, 64)} alt="" />
                  )}
                </div>
              ))}
            </>
          )}
          <div ref={chatEndRef} />
        </div>

        <div className={styles.composer}>
          <textarea
            className={styles.composerInput}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void sendDm()
              }
            }}
            placeholder="输入私信内容，Enter 发送，Shift+Enter 换行"
            rows={2}
          />
          <button className={styles.sendBtn} onClick={() => void sendDm()} disabled={sending || !draft.trim()}>
            {sending ? '发送中…' : '发送'}
          </button>
        </div>
      </div>
    )
  }

  /* ---------- 消息列表 ---------- */
  const badge = (n: number): JSX.Element | null =>
    n > 0 ? <span className={styles.tabBadge}>{n > 99 ? '99+' : n}</span> : null

  return (
    <div className={styles.page}>
      <h1 className={styles.title}>消息</h1>

      <div className={styles.tabs}>
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`${styles.tab} ${tab === t.key ? styles.tabActive : ''}`}
            onClick={() => setTab(t.key)}
          >
            <span>{t.icon}</span>
            {t.label}
            {t.key === 'reply' && badge(unread.reply)}
            {t.key === 'at' && badge(unread.at)}
            {t.key === 'like' && badge(unread.like)}
            {t.key === 'dm' && badge(unread.chat)}
          </button>
        ))}
      </div>

      <div className={styles.listBox} onScroll={onScroll}>
        {loading ? (
          <div className={styles.centerBox}>
            <Spinner size={26} />
          </div>
        ) : error === '__NEED_LOGIN__' ? (
          <EmptyState icon="🔐" title="需要登录" desc="登录后可查看消息" />
        ) : error ? (
          <div className={styles.centerBox}>
            <div className={styles.errorText}>{error}</div>
            <button className={styles.retryBtn} onClick={() => void load(tab, 1, false)}>
              重试
            </button>
          </div>
        ) : tab === 'dm' ? (
          sessions.length === 0 ? (
            <div className={styles.dmEmpty}>
              <EmptyState
                icon="✉️"
                title="私信会话暂不可用"
                desc="B 站私信会话列表接口需要特殊签名，当前版本已支持「从 UP 主页发私信」，可直接给任意 UP 主发送消息。"
              />
              <div className={styles.dmTip}>
                <strong>怎么发私信？</strong>
                <span>进入任意 UP 主主页 → 点击「✉️ 私信」按钮即可</span>
              </div>
            </div>
          ) : (
            sessions.map((s) => (
              <button key={s.talkerId} className={styles.sessionRow} onClick={() => void openChat(s)}>
                <img className={styles.sessionAvatar} src={avatarUrl(s.face, 80)} alt="" />
                <div className={styles.sessionInfo}>
                  <div className={styles.sessionTop}>
                    <span className={styles.sessionName}>{s.name}</span>
                    <span className={styles.sessionTime}>{formatRelativeTime(s.lastTs)}</span>
                  </div>
                  <div className={styles.sessionBottom}>
                    <span className={styles.sessionLast}>{s.lastText || '暂无消息'}</span>
                    {s.unread > 0 && <span className={styles.sessionBadge}>{s.unread}</span>}
                  </div>
                </div>
              </button>
            ))
          )
        ) : tab === 'reply' ? (
          replyList.length === 0 ? (
            <EmptyState icon="💬" title="暂无回复" desc="有人回复你的评论时会显示在这里" />
          ) : (
            replyList.map((m) => (
              <div key={m.id} className={styles.msgCard}>
                <img
                  className={styles.msgAvatar}
                  src={avatarUrl(m.user.face, 80)}
                  alt=""
                  onClick={() => navigate(`/up/${m.user.mid}`)}
                />
                <div className={styles.msgBody}>
                  <div className={styles.msgHead}>
                    <span className={styles.msgName} onClick={() => navigate(`/up/${m.user.mid}`)}>
                      {m.user.name}
                    </span>
                    <span className={styles.msgTime}>{formatRelativeTime(m.ctime)}</span>
                  </div>
                  <p className={styles.msgText}>{m.content}</p>
                  {m.sourceContent && m.sourceContent !== m.title && (
                    <div className={styles.msgQuote}>我原来评论：{m.sourceContent}</div>
                  )}
                  <div className={styles.msgFoot}>
                    {m.title && m.title !== m.sourceContent && (
                      <span className={styles.msgTitle}>《{m.title}》</span>
                    )}
                    <button
                      className={styles.jumpBtn}
                      onClick={() => jumpTo(m.businessId, m.oid, m.targetId, m.uri)}
                    >
                      查看详情 →
                    </button>
                  </div>
                </div>
              </div>
            ))
          )
        ) : tab === 'at' ? (
          atList.length === 0 ? (
            <EmptyState icon="📣" title="暂无 @ 提醒" desc="有人 @ 你时会显示在这里" />
          ) : (
            atList.map((m) => (
              <div key={m.id} className={styles.msgCard}>
                <img
                  className={styles.msgAvatar}
                  src={avatarUrl(m.user.face, 80)}
                  alt=""
                  onClick={() => navigate(`/up/${m.user.mid}`)}
                />
                <div className={styles.msgBody}>
                  <div className={styles.msgHead}>
                    <span className={styles.msgName} onClick={() => navigate(`/up/${m.user.mid}`)}>
                      {m.user.name}
                    </span>
                    <span className={styles.msgTime}>{formatRelativeTime(m.ctime)}</span>
                  </div>
                  <p className={styles.msgText}>{m.content || '在内容中 @ 了你'}</p>
                  <div className={styles.msgFoot}>
                    {m.title && <span className={styles.msgTitle}>《{m.title}》</span>}
                    <button
                      className={styles.jumpBtn}
                      onClick={() => jumpTo(m.businessId, m.oid, m.targetId, m.uri)}
                    >
                      查看详情 →
                    </button>
                  </div>
                </div>
              </div>
            ))
          )
        ) : likeList.length === 0 ? (
          <EmptyState icon="👍" title="暂无点赞" desc="有人赞你的评论或动态时会显示在这里" />
        ) : (
          likeList.map((m) => (
            <div key={m.id} className={styles.msgCard}>
              <div className={styles.likeAvatars}>
                {m.users.slice(0, 3).map((u) => (
                  <img
                    key={u.mid}
                    className={styles.msgAvatar}
                    src={avatarUrl(u.face, 80)}
                    alt=""
                    onClick={() => navigate(`/up/${u.mid}`)}
                  />
                ))}
              </div>
              <div className={styles.msgBody}>
                <div className={styles.msgHead}>
                  <span className={styles.msgName}>
                    {m.users[0]?.name ?? '有人'}
                    {m.count > 1 && ` 等 ${m.count} 人`}
                  </span>
                  <span className={styles.msgTime}>{formatRelativeTime(m.ctime)}</span>
                </div>
                <p className={styles.msgText}>赞了你{m.sourceContent ? '的评论' : '的内容'}</p>
                {m.sourceContent && <div className={styles.msgQuote}>{m.sourceContent}</div>}
                <div className={styles.msgFoot}>
                  {m.title && <span className={styles.msgTitle}>《{m.title}》</span>}
                  <button
                    className={styles.jumpBtn}
                    onClick={() => jumpTo(m.businessId, m.oid, m.targetId, m.uri)}
                  >
                    查看详情 →
                  </button>
                </div>
              </div>
            </div>
          ))
        )}

        {loadingMore && (
          <div className={styles.loadingMore}>
            <Spinner size={20} />
            <span>加载中…</span>
          </div>
        )}
        {!hasMore && !loading && <div className={styles.noMore}>没有更多了</div>}
      </div>
    </div>
  )
}
