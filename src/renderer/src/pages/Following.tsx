/**
 * 关注动态页
 */
import { useNavigate } from 'react-router-dom'
import { useApp } from '../lib/context'
import { DynamicList } from '../components/DynamicList'
import { avatarUrl } from '../lib/format'
import styles from './Following.module.css'

export function FollowingPage(): JSX.Element {
  const { user } = useApp()
  const navigate = useNavigate()

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>关注动态</h1>
        {user && (
          <button className={styles.userChip} onClick={() => navigate(`/up/${user.mid}`)}>
            <img src={avatarUrl(user.face, 48)} alt={user.uname} />
            <span>{user.uname}</span>
          </button>
        )}
      </div>
      <DynamicList />
    </div>
  )
}
