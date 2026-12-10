/**
 * 主布局：自定义标题栏 + 侧边导航 + 内容区
 */
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { MobileNav } from './MobileNav'
import { SearchBox } from './SearchBox'
import { ErrorBoundary } from './ErrorBoundary'
import { commitScroll, restoreScroll, saveScroll } from '../lib/scrollMemory'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../lib/context'
import { FEED_REFRESH_EVENT } from '../lib/feedEvents'
import { avatarUrl } from '../lib/format'
import { LoginModal } from './LoginModal'
import { DownloadPanel } from './DownloadPanel'
import styles from './Layout.module.css'

interface NavItem {
  to: string
  label: string
  icon: JSX.Element
  /** 需要登录 */
  auth?: boolean
}

const icon = (path: string): JSX.Element => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={path} />
  </svg>
)

const NAV_MAIN: NavItem[] = [
  { to: '/', label: '首页推荐', icon: icon('M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9.5z') },
  { to: '/following', label: '关注动态', icon: icon('M4 19.5A2.5 2.5 0 016.5 17H20M4 19.5A2.5 2.5 0 006.5 22H20V2H6.5A2.5 2.5 0 004 4.5v15z'), auth: true },
  { to: '/popular', label: '热门排行', icon: icon('M13 2L4.5 13.5H11L9.5 22 19 10h-6.5L13 2z') },
  { to: '/regions', label: '分区浏览', icon: icon('M3 3h7v7H3V3zm11 0h7v7h-7V3zM3 14h7v7H3v-7zm11 0h7v7h-7v-7z') },
  { to: '/feed', label: '刷视频', icon: icon('M12 3v18M6 8l6-5 6 5M6 16l6 5 6-5') },
  { to: '/live', label: '直播', icon: icon('M23 7l-7 5 7 5V7zM14 5H3a2 2 0 00-2 2v10a2 2 0 002 2h11a2 2 0 002-2V7a2 2 0 00-2-2z') }
]

const NAV_USER: NavItem[] = [
  { to: '/profile', label: '我的主页', icon: icon('M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z'), auth: true },
  { to: '/message', label: '消息', icon: icon('M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2v10z'), auth: true },
  { to: '/history', label: '观看历史', icon: icon('M12 8v5l3 2M3 12a9 9 0 1018 0 9 9 0 00-18 0z'), auth: true },
  { to: '/favorites', label: '我的收藏', icon: icon('M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5L2.6 9.8l6.5-.9L12 3z'), auth: true },
  { to: '/toview', label: '稍后再看', icon: icon('M12 6v6l4 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z'), auth: true },
  { to: '/settings', label: '设置', icon: icon('M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1A1.7 1.7 0 006.9 19a1.7 1.7 0 00-1.9.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H1a2 2 0 110-4h.1A1.7 1.7 0 003 6.9a1.7 1.7 0 00-.3-1.9l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.9.3H7.5A1.7 1.7 0 009 1.5V1a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9V7.5A1.7 1.7 0 0021 9h.1a2 2 0 110 4H21a1.7 1.7 0 00-1.5 1z') }
]

export function Layout(): JSX.Element {
  const { user, settings, toggleTheme, openLogin, downloads, updateSettings } = useApp()
  const [showLogin, setShowLogin] = useState(false)
  const [showDownloads, setShowDownloads] = useState(false)
  const [msgUnread, setMsgUnread] = useState(0)
  /** 窗口是否最大化：决定右上角显示「最大化」还是「还原」图标 */
  const [maximized, setMaximized] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()

  // 同步窗口最大化状态。
  // 除了点击自绘按钮，双击标题栏 / Win+↑ / 贴边吸附 / 还原 都会改变状态，
  // 主进程统一推送，保证图标永远与真实窗口状态一致。
  useEffect(() => {
    let alive = true
    void window.bili.window
      .isMaximized()
      .then((r) => {
        if (alive && r.ok) setMaximized(Boolean(r.data))
      })
      .catch(() => {})
    const off = window.bili.window.onMaximizeChange((m) => setMaximized(m))
    return () => {
      alive = false
      off()
    }
  }, [])

  // 全局 openLogin() 通过自定义事件唤醒弹窗
  useEffect(() => {
    const handler = (): void => setShowLogin(true)
    window.addEventListener('bili:open-login', handler)
    return () => window.removeEventListener('bili:open-login', handler)
  }, [])

  /**
   * 轮询消息未读数，用于侧边栏「消息」入口的角标。
   * 未登录时跳过。
   *
   * 注意：这里只依赖 user。原来还把 location.pathname 放进依赖，
   * 导致**每切一次页面就多发一次请求并重建 60 秒定时器**。
   * 路由变化时的即时刷新由下面那个独立 effect 负责。
   */
  const unreadRefreshingRef = useRef(false)
  const refreshUnread = useCallback(async (): Promise<void> => {
    // 防重入：路由快速切换时不叠加并发请求
    if (unreadRefreshingRef.current) return
    unreadRefreshingRef.current = true
    try {
      const r = await window.bili.msgUnread()
      if (!r.ok) return
      const u = r.data
      setMsgUnread(u.reply + u.at + u.like + (u.chat ?? 0))
    } catch {
      /* 忽略 */
    } finally {
      unreadRefreshingRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!user) {
      setMsgUnread(0)
      return
    }
    void refreshUnread()
    const timer = setInterval(() => void refreshUnread(), 60000)
    return () => clearInterval(timer)
  }, [user, refreshUnread])

  /* 路由变化时补刷一次未读数（不重建定时器） */
  useEffect(() => {
    if (!user) return
    void refreshUnread()
  }, [location.pathname, user, refreshUnread])

  // 播放页与刷视频页需要占满内容区（无内边距、独立滚动）
  const isVideoPage = location.pathname.startsWith('/video/')
  const isFeedPage = location.pathname.startsWith('/feed')

  /* ---------- 页面切换入场动画 ----------
   * 不改 DOM 结构（避免破坏 .content 的 flex 链路和播放器），
   * 只给容器加一个「重放一次」的动画类：
   * 路由变化时先移除 class，下一帧再加回，CSS 动画就会重新播放。
   * 视频页/刷视频页跳过 —— 它们常驻播放，做整体淡入反而干扰观感。
   */
  const [pageAnimClass, setPageAnimClass] = useState('')
  useEffect(() => {
    if (isVideoPage || isFeedPage) {
      setPageAnimClass('')
      return
    }
    setPageAnimClass('')
    const raf = requestAnimationFrame(() => setPageAnimClass('page-enter'))
    return () => cancelAnimationFrame(raf)
  }, [location.pathname, isVideoPage, isFeedPage])

  /* ---------- 列表滚动位置记忆 ----------
   * 从长列表点进视频，看完返回时列表会跳回顶部，得重新往下翻 ——
   * 这是日常使用中最烦人的摩擦之一。这里按路由记住 .content 的滚动位置。
   *
   * 关键点：必须在「路由切换之前」保存。
   * 如果放在 location.pathname 变化的 effect 里，React 已经把新页面
   * 渲染出来了，此时 .content 的 scrollTop 是新页面的 0，旧位置早就丢了。
   *
   * 所以分两个时机：
   *   1. 滚动时持续记录（节流）—— 最可靠，不依赖任何时机
   *   2. 路由变化后恢复
   */
  const prevPathRef = useRef(location.pathname)

  /* 持续记录当前页面的滚动位置（节流 200ms） */
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('main[class*="content"]')
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const onScroll = (): void => {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        saveScroll(location.pathname)
      }, 200)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (timer) clearTimeout(timer)
      /* 离开前落盘「最后已知位置」。
       * 注意用 commitScroll 而不是 saveScroll —— 此刻 React 已渲染新页面，
       * .content 的 scrollTop 已经是 0，直接读 DOM 会把正确值覆盖掉。 */
      commitScroll(location.pathname)
    }
  }, [location.pathname])

  /* 进入新页面后恢复位置 */
  useEffect(() => {
    const cur = location.pathname
    const prev = prevPathRef.current
    if (prev === cur) return
    prevPathRef.current = cur
    if (!isVideoPage && !isFeedPage) restoreScroll(cur)
  }, [location.pathname, isVideoPage, isFeedPage])

  /* 页面卸载/刷新前也保存一次，避免直接关窗口丢失 */
  useEffect(() => {
    const onBeforeUnload = (): void => saveScroll(location.pathname)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [location.pathname])

  const collapsed = Boolean(settings.sidebarCollapsed)
  const activeDownloads = Object.values(downloads).filter(
    (d) => d.status === 'downloading' || d.status === 'merging'
  ).length

  const handleNavClick = (item: NavItem, e: React.MouseEvent): void => {
    if (item.auth && !user) {
      e.preventDefault()
      setShowLogin(true)
      return
    }
    /* ---------- 「刷视频」的二次点击 = 刷新 ----------
     * 需求：
     *   - 从其他分区切到刷视频 → 不自动刷新，恢复上次看到的位置
     *   - 已经处在刷视频页，再点一次「刷视频」→ 刷新推荐流
     *
     * NavLink 点击同一个路由时默认什么都不做（路由没变化），
     * 所以这里主动派发事件，由 FeedPage 监听并重新拉列表。
     * 不能在这里 navigate(0) 或改 key —— 那会整页重载，
     * 播放器会被销毁重建，体验很差。
     */
    if (item.to === '/feed' && location.pathname.startsWith('/feed')) {
      e.preventDefault()
      window.dispatchEvent(new CustomEvent(FEED_REFRESH_EVENT))
    }
  }

  const themeIcon = settings.theme === 'dark' ? '☀️' : '🌙'

  return (
    <div className={styles.shell} data-collapsed={collapsed ? 'true' : 'false'}>
      {/* 顶部标题栏 */}
      <header
        className={`${styles.titlebar} drag`}
        // frame:false 后系统不再提供「双击标题栏最大化/还原」，需自行实现。
        // 只在拖拽区（非按钮/搜索框）触发，避免误触。
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement
          if (target.closest('button, input, a, .no-drag')) return
          void window.bili.window.maximize().then((r) => {
            if (r.ok) setMaximized(Boolean(r.data))
          })
        }}
      >
        <div className={styles.brand}>
          <span className={styles.logo}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="var(--pink)">
              <rect x="2" y="5" width="20" height="14" rx="4" />
              <path d="M8 9.5l3 2.5-3 2.5v-5zM16 9.5l-3 2.5 3 2.5v-5z" fill="#fff" />
            </svg>
          </span>
          <span className={styles.brandName}>BiliDesktop</span>
        </div>

        {/* 搜索框自带外层容器（含联想下拉的定位上下文） */}
        <SearchBox />

        <div className={`${styles.actions} no-drag`}>
          <button
            className={styles.iconBtn}
            onClick={() => setShowDownloads((v) => !v)}
            title="下载管理"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3" />
            </svg>
            {activeDownloads > 0 && <span className={styles.badgeDot}>{activeDownloads}</span>}
          </button>

          <button className={styles.iconBtn} onClick={toggleTheme} title="切换主题">
            {themeIcon}
          </button>

          {user ? (
            <div
              className={styles.userChip}
              onClick={() => navigate('/profile')}
              title={`${user.uname} · 查看个人主页`}
            >
              <img src={avatarUrl(user.face, 64)} alt={user.uname} />
              <span className={styles.userName}>{user.uname}</span>
            </div>
          ) : (
            <button className={styles.loginBtn} onClick={() => setShowLogin(true)}>
              登录
            </button>
          )}
        </div>

        {/*
          自绘窗口控制按钮。
          之前用 Electron 原生 titleBarOverlay，Windows 会单独绘制一块不透明色块，
          与半透明模糊的标题栏颜色对不齐，深浅色切换时右上角显得「和软件不是一个整体」。
          现在改为自绘，与标题栏共用同一背景层，视觉上完全融合。
        */}
        <div className={`${styles.windowControls} no-drag`}>
          <button
            className={styles.winBtn}
            onClick={() => void window.bili.window.minimize()}
            title="最小化"
            aria-label="最小化"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
          <button
            className={styles.winBtn}
            onClick={async () => {
              const r = await window.bili.window.maximize()
              if (r.ok) setMaximized(Boolean(r.data))
            }}
            title={maximized ? '向下还原' : '最大化'}
            aria-label={maximized ? '向下还原' : '最大化'}
          >
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
                <path d="M2.5 2.5V0.5h7v7h-2" stroke="currentColor" strokeWidth="1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
              </svg>
            )}
          </button>
          <button
            className={`${styles.winBtn} ${styles.winBtnClose}`}
            onClick={() => void window.bili.window.close()}
            title="关闭"
            aria-label="关闭"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
        </div>
      </header>

      <div className={styles.body}>
        {/* 侧边栏 */}
        <aside className={styles.sidebar}>
          <button
            className={styles.collapseBtn}
            onClick={() => void updateSettings({ sidebarCollapsed: !collapsed })}
            title={collapsed ? '展开侧边栏' : '收起侧边栏（只显示图标）'}
          >
            {collapsed ? '»' : '«'}
          </button>
          <nav className={styles.nav}>
            {NAV_MAIN.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) => `${styles.navItem} ${isActive ? styles.navActive : ''}`}
                onClick={(e) => handleNavClick(item, e)}
              >
                {item.icon}
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>

          <div className={styles.navDivider}>我的</div>

          <nav className={styles.nav}>
            {NAV_USER.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `${styles.navItem} ${isActive ? styles.navActive : ''}`}
                onClick={(e) => handleNavClick(item, e)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.to === '/message' && msgUnread > 0 && (
                  <span className={styles.navBadge}>{msgUnread > 99 ? '99+' : msgUnread}</span>
                )}
              </NavLink>
            ))}
          </nav>

          <div className={styles.sidebarFooter}>
            <div className={styles.tip}>第三方客户端 · 仅供学习</div>
            <div className={styles.version}>v1.6.9</div>
          </div>
        </aside>

        {/* 内容区 */}
        <main
          className={`${styles.content} ${isVideoPage ? styles.contentVideo : ''} ${
            isFeedPage ? styles.contentFeed : ''
          } ${pageAnimClass}`}
        >
          {/* 渲染异常兜底：出错时只影响当前页面，侧边栏/标题栏仍可用。
              resetKey 传 pathname，切换路由后自动清除错误状态。 */}
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </main>
      </div>

      {showLogin && <LoginModal onClose={() => setShowLogin(false)} />}
      {showDownloads && <DownloadPanel onClose={() => setShowDownloads(false)} />}

      {/* 移动端底部导航 */}
      <MobileNav />
    </div>
  )
}
