/**
 * 通用 UI 基础组件
 */
import type { ReactNode } from 'react'
import styles from './ui.module.css'

/** 加载骨架卡片 */
export function CardSkeleton(): JSX.Element {
  return (
    <div className={styles.skeletonCard}>
      <div className={styles.skeletonCover} />
      <div className={styles.skeletonLine} style={{ width: '90%' }} />
      <div className={styles.skeletonLine} style={{ width: '60%' }} />
    </div>
  )
}

/** 网格骨架屏 */
export function GridSkeleton({ count = 12 }: { count?: number }): JSX.Element {
  return (
    <div className={styles.grid}>
      {Array.from({ length: count }).map((_, i) => (
        <CardSkeleton key={i} />
      ))}
    </div>
  )
}

/** 加载中指示器 */
export function Spinner({ size = 24 }: { size?: number }): JSX.Element {
  return (
    <span
      className={styles.spinner}
      style={{ width: size, height: size, borderWidth: Math.max(2, size / 10) }}
    />
  )
}

/** 空状态 */
export function EmptyState({
  icon = '📭',
  title,
  desc,
  action
}: {
  icon?: string
  title: string
  desc?: string
  action?: ReactNode
}): JSX.Element {
  return (
    <div className={styles.empty}>
      <div className={styles.emptyIcon}>{icon}</div>
      <div className={styles.emptyTitle}>{title}</div>
      {desc && <div className={styles.emptyDesc}>{desc}</div>}
      {action && <div className={styles.emptyAction}>{action}</div>}
    </div>
  )
}

/** 错误状态 */
export function ErrorState({
  message,
  onRetry
}: {
  message: string
  onRetry?: () => void
}): JSX.Element {
  return (
    <div className={styles.empty}>
      <div className={styles.emptyIcon}>⚠️</div>
      <div className={styles.emptyTitle}>加载失败</div>
      <div className={styles.emptyDesc}>{message}</div>
      {onRetry && (
        <button className={styles.retryBtn} onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  )
}

/** 页面区块标题 */
export function SectionHeader({
  title,
  extra
}: {
  title: string
  extra?: ReactNode
}): JSX.Element {
  return (
    <div className={styles.sectionHeader}>
      <h2 className={styles.sectionTitle}>
        <span className={styles.sectionAccent} />
        {title}
      </h2>
      {extra}
    </div>
  )
}

/** 进度条 */
export function ProgressBar({ value, color }: { value: number; color?: string }): JSX.Element {
  return (
    <div className={styles.progressTrack}>
      <div
        className={styles.progressFill}
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }}
      />
    </div>
  )
}

/** 分页控件 */
export function Pagination({
  page,
  hasMore,
  loading,
  onChange
}: {
  page: number
  hasMore: boolean
  loading: boolean
  onChange: (page: number) => void
}): JSX.Element {
  return (
    <div className={styles.pagination}>
      <button
        className={styles.pageBtn}
        disabled={page <= 1 || loading}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </button>
      <span className={styles.pageNum}>第 {page} 页</span>
      <button
        className={styles.pageBtn}
        disabled={!hasMore || loading}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
    </div>
  )
}
