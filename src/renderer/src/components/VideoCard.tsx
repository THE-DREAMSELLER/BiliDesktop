/**
 * 视频卡片：网格与列表两种形态，支持右键菜单（不感兴趣 / 屏蔽）
 */
import { memo, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { VideoCard } from '../../../shared/types'
import { useApp } from '../lib/context'
import { formatCount, formatDuration, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import { NotInterestedDialog } from './NotInterestedDialog'
import { FavPicker } from './FavPicker'
import styles from './VideoCard.module.css'

interface Props {
  video: VideoCard
  /** 卡片宽度（网格模式），列表模式忽略 */
  variant?: 'grid' | 'list'
  /** 推荐理由标签 */
  badge?: string
  /** 点击时额外回调 */
  onClick?: (video: VideoCard) => void
}

/**
 * 视频卡片。
 *
 * 用 React.memo 包一层：首页是无限追加的列表（24 条/页，滚 30 页就是
 * 700+ 张卡），没有 memo 时每次追加都会把已存在的全部卡片重渲染一遍
 * （每张卡都要跑 useApp()、创建若干闭包、多次 formatCount）。
 *
 * 注意：调用方必须用**稳定的 key**（bvid，不要拼 idx），否则 memo 失效。
 */
export const VideoCardItem = memo(function VideoCardItem({
  video,
  variant = 'grid',
  badge,
  onClick
}: Props): JSX.Element {
  const navigate = useNavigate()
  const { settings, updateSettings, toast, user, openLogin } = useApp()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  /** 推荐流卡片不带 tid 时，右键后按需拉取详情补全 */
  const [tidInfo, setTidInfo] = useState<{ tid: number; tname: string } | null>(null)
  /** 右键时按需拉取的标签 */
  const [tags, setTags] = useState<{ id: number; name: string }[]>([])
  const [showNi, setShowNi] = useState(false)
  /** 右键菜单的降级提示（分区/标签拉取失败时说明原因） */
  const [menuHint, setMenuHint] = useState('')
  /** 收藏夹选择弹窗（右键「收藏到…」打开） */
  const [showFav, setShowFav] = useState(false)
  /** 「稍后再看」请求中，防止连点重复提交 */
  const [toViewBusy, setToViewBusy] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const tid = video.tid ?? tidInfo?.tid
  const tname = video.tname || tidInfo?.tname || (tid != null ? `分区 ${tid}` : '')

  // 有别的卡片打开菜单时，关闭自己的（保证同一时刻只有一个右键菜单）
  useEffect(() => {
    const onOtherOpen = (e: Event): void => {
      const detail = (e as CustomEvent<string>).detail
      if (detail !== video.bvid) setMenu(null)
    }
    window.addEventListener('bili:video-menu-open', onOtherOpen)
    return () => window.removeEventListener('bili:video-menu-open', onOtherOpen)
  }, [video.bvid])

  const handleClick = (): void => {
    if (onClick) {
      onClick(video)
      return
    }
    navigate(`/video/${video.bvid}`)
  }

  const openMenu = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    // 通知其它卡片关闭菜单
    window.dispatchEvent(new CustomEvent('bili:video-menu-open', { detail: video.bvid }))
    setMenu({ x: e.clientX, y: e.clientY })

    // 缺少分区信息时，异步补全（不阻塞菜单弹出）
    if (video.tid == null && !tidInfo) {
      void (async () => {
        try {
          const res = await window.bili.detail(video.bvid)
          if (res.ok && res.data.tid != null) {
            setTidInfo({
              tid: res.data.tid,
              tname: res.data.tname || `分区 ${res.data.tid}`
            })
          }
        } catch {
          /* 右键菜单的「屏蔽分区」是可选增强项：拉取失败时菜单主体
           * （复制链接、不感兴趣等）仍可用，静默降级是合理设计。
           * 但不能完全无声 —— 记一个标记，在菜单里说明原因。 */
          setMenuHint('分区信息获取失败，暂时无法屏蔽分区')
        }
      })()
    }

    // 拉取标签（用于"屏蔽此标签"）
    if (tags.length === 0) {
      void (async () => {
        try {
          const res = await window.bili.tags(video.bvid)
          if (res.ok) setTags(res.data.slice(0, 8))
        } catch {
          setMenuHint('标签获取失败，暂时无法按标签屏蔽')
        }
      })()
    }
  }

  const blockTag = (tag: string): void => {
    const list = settings.blockedKeywords ?? []
    if (list.includes(tag)) {
      toast('已屏蔽过该标签', 'info')
    } else {
      void updateSettings({ blockedKeywords: [...list, tag] })
      toast(`已屏蔽标签：${tag}`, 'success')
    }
    setMenu(null)
  }

  // 点击外部 / 滚动 / Esc 关闭菜单
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const hideThis = (): void => {
    setMenu(null)
    setShowNi(true)
  }

  const blockUp = (): void => {
    const list = settings.blockedMids ?? []
    if (list.some((m) => m.mid === video.owner.mid)) {
      toast('已屏蔽过该 UP 主', 'info')
    } else {
      void updateSettings({
        blockedMids: [...list, { mid: video.owner.mid, name: video.owner.name }]
      })
      toast(`已屏蔽 UP 主：${video.owner.name}`, 'success')
    }
    setMenu(null)
  }

  const blockTid = (): void => {
    if (tid == null) return
    const list = settings.blockedTids ?? []
    const id = String(tid)
    if (list.some((t) => t.id === id)) {
      toast('已屏蔽过该分区', 'info')
    } else {
      void updateSettings({
        blockedTids: [...list, { id, name: tname }]
      })
      toast(`已屏蔽分区：${tname}`, 'success')
    }
    setMenu(null)
  }

  /**
   * 打开「收藏到…」弹窗。
   *
   * 收藏必须登录（B 站收藏接口需要 SESSDATA），未登录时引导登录，
   * 而不是静默失败让用户以为点坏了。
   */
  const openFavPicker = (): void => {
    setMenu(null)
    if (!user) {
      toast('请先登录后再收藏', 'info')
      openLogin()
      return
    }
    setShowFav(true)
  }

  /** 加入稍后再看 */
  const addToView = async (): Promise<void> => {
    setMenu(null)
    if (!user) {
      toast('请先登录后再添加', 'info')
      openLogin()
      return
    }
    if (toViewBusy) return
    // aid 为 0 说明列表接口没返回（极少数情况），此时无法调用接口
    if (!video.aid) {
      toast('该视频缺少 aid，无法添加到稍后再看', 'error')
      return
    }
    setToViewBusy(true)
    try {
      // 主进程返回 true=新加入 / false=本来就在里面，据此给出准确反馈
      const isNew = unwrap(await window.bili.toViewAdd(video.aid))
      toast(isNew ? '已添加到稍后再看' : '该视频已在稍后再看中', isNew ? 'success' : 'info')
    } catch (err) {
      toast((err as Error).message || '添加失败', 'error')
    } finally {
      setToViewBusy(false)
    }
  }

  const contextMenu = menu ? (
    <div
      ref={menuRef}
      className={styles.ctxMenu}
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 高频操作放最上面：收藏 / 稍后再看 */}
      <button className={styles.ctxItem} onClick={openFavPicker}>
        <span>⭐</span> 收藏到…
      </button>
      <button className={styles.ctxItem} onClick={() => void addToView()} disabled={toViewBusy}>
        <span>🕐</span> {toViewBusy ? '添加中…' : '稍后再看'}
      </button>

      <div className={styles.ctxDivider} />

      <button className={styles.ctxItem} onClick={hideThis}>
        <span>🚫</span> 不感兴趣…
      </button>
      <button className={styles.ctxItem} onClick={blockUp}>
        <span>👤</span> 屏蔽此 UP 主
        <em className={styles.ctxHint}>{video.owner.name}</em>
      </button>
      {tid != null && (
        <button className={styles.ctxItem} onClick={blockTid}>
          <span>🗂️</span> 屏蔽此分区
          <em className={styles.ctxHint}>{tname ?? tid}</em>
        </button>
      )}

      {tags.length > 0 && <div className={styles.ctxDivider} />}
      {tags.length > 0 && <div className={styles.ctxLabel}>按标签屏蔽</div>}
      {tags.map((t) => (
        <button key={t.id} className={styles.ctxItem} onClick={() => blockTag(t.name)}>
          <span>🏷️</span> {t.name}
        </button>
      ))}

      {/* 降级提示：分区/标签拉取失败时说明为什么菜单里少了对应项 */}
      {menuHint && <div className={styles.ctxWarn}>{menuHint}</div>}
    </div>
  ) : null

  const niDialog = showNi ? (
    <NotInterestedDialog
      // 用补全后的分区信息，保证弹窗里「分区」选项可用
      video={{ ...video, tid, tname }}
      onClose={() => setShowNi(false)}
    />
  ) : null

  /* 收藏夹选择弹窗：复用详情页同一个组件，支持多选 + 新建收藏夹。
   * FavPicker 内部已负责成功提示，这里 onDone 只关弹窗，避免重复 toast。 */
  const favPicker = showFav ? (
    <FavPicker aid={video.aid} onClose={() => setShowFav(false)} onDone={() => setShowFav(false)} />
  ) : null

  if (variant === 'list') {
    return (
      <>
        <div className={styles.listItem} onClick={handleClick} onContextMenu={openMenu} role="button" tabIndex={0}>
          <div className={styles.listCover}>
            <img src={imageUrl(video.cover, 480)} alt={video.title} loading="lazy" />
            <span className={styles.duration}>{formatDuration(video.duration)}</span>
          </div>
          <div className={styles.listInfo}>
            <h3 className={styles.listTitle} title={video.title}>
              {video.title}
            </h3>
            <div className={styles.listMeta}>
              <span className={styles.up}>
                <span className={styles.upIcon}>UP</span>
                {video.owner.name}
              </span>
              <span>{formatCount(video.stat.view)} 播放</span>
              <span>{formatRelativeTime(video.pubdate)}</span>
            </div>
            {video.desc && <p className={styles.desc}>{video.desc}</p>}
          </div>
        </div>
        {contextMenu}{niDialog}{favPicker}
      </>
    )
  }

  return (
    <>
      <div className={styles.card} onClick={handleClick} onContextMenu={openMenu} role="button" tabIndex={0}>
      <div className={styles.coverWrap}>
        <img src={imageUrl(video.cover, 480)} alt={video.title} loading="lazy" />
        <span className={styles.duration}>{formatDuration(video.duration)}</span>
        {badge && <span className={styles.badge}>{badge}</span>}
        <div className={styles.coverOverlay}>
          <span className={styles.playStat}>
            <PlayIcon /> {formatCount(video.stat.view)}
          </span>
          <span className={styles.playStat}>
            <DanmakuIcon /> {formatCount(video.stat.danmaku)}
          </span>
        </div>
      </div>
      <div className={styles.coverFooter}>
        <h3 className={styles.title} title={video.title}>
          {video.title}
        </h3>
        <div className={styles.meta}>
          <span className={styles.upName}>{video.owner.name}</span>
          <span className={styles.time}>{formatRelativeTime(video.pubdate)}</span>
        </div>
      </div>
      </div>
      {contextMenu}{niDialog}{favPicker}
    </>
  )
})

function PlayIcon(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M4 2.5v11l9-5.5-9-5.5z" />
    </svg>
  )
}

function DanmakuIcon(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M2 2h12a1 1 0 011 1v8a1 1 0 01-1 1H6l-3 3v-3H2a1 1 0 01-1-1V3a1 1 0 011-1zm2 3v1.5h8V5H4zm0 3v1.5h5V8H4z" />
    </svg>
  )
}
