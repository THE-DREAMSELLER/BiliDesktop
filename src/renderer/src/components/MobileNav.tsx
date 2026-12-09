/**
 * 窄屏底部导航（窗口宽度 ≤768px 时显示）。
 * 宽屏下由 CSS 媒体查询自动隐藏，桌面端主界面不受影响。
 */
import { NavLink, useLocation } from 'react-router-dom'
import { useApp } from '../lib/context'
import { FEED_REFRESH_EVENT } from '../lib/feedEvents'
import styles from './MobileNav.module.css'

const TABS = [
  { to: '/', label: '首页', icon: '🏠' },
  { to: '/regions', label: '分区', icon: '🗂️' },
  { to: '/feed', label: '刷视频', icon: '📱' },
  { to: '/message', label: '消息', icon: '💬', auth: true },
  { to: '/profile', label: '我的', icon: '👤', auth: true }
]

export function MobileNav(): JSX.Element {
  const { user } = useApp()
  const location = useLocation()

  /**
   * 与桌面端侧边栏一致：已经在刷视频页时再点「刷视频」= 刷新推荐流；
   * 从其他页面进入则不刷新，恢复上次会话。
   */
  const handleClick = (to: string, e: React.MouseEvent): void => {
    if (to === '/feed' && location.pathname.startsWith('/feed')) {
      e.preventDefault()
      window.dispatchEvent(new CustomEvent(FEED_REFRESH_EVENT))
    }
  }

  return (
    <nav className={styles.mobileNav}>
      {TABS.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end={t.to === '/'}
          onClick={(e) => handleClick(t.to, e)}
          className={({ isActive }) => `${styles.tab} ${isActive ? styles.tabActive : ''}`}
        >
          <span className={styles.icon}>{t.icon}</span>
          <span className={styles.label}>{t.label}</span>
        </NavLink>
      ))}
    </nav>
  )
}
