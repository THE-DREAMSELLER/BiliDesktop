/**
 * 全局提示组件
 *
 * 动效说明：入场用 toastIn（上浮+轻微放大），退场用 toastOut（淡出+下移）。
 * 退场需要先在状态里标记 leaving，等 CSS 动画播完（180ms）再真正移除，
 * 否则节点会瞬间消失、看不到任何过渡。
 *
 * 位置：底部居中，而不是顶部居中。
 * 原来固定在 `top: header + 12px`，正好压在搜索栏和页面标题上 ——
 * 点个赞弹出一条「已点赞」挡住标题，视觉上非常突兀。底部居中不遮
 * 任何交互区域，视线扫过时也不打断阅读。
 */
import { createContext, useCallback, useContext, useRef, useState } from 'react'
import styles from './Toast.module.css'

type ToastType = 'info' | 'success' | 'error'

interface ToastItem {
  id: number
  message: string
  type: ToastType
  leaving?: boolean
}

interface ToastApi {
  show: (message: string, type?: ToastType) => void
}

const ToastContext = createContext<ToastApi | null>(null)

/** 提示停留时长（毫秒） */
const TOAST_DURATION = 2600
/** 退场动画时长，需与 Toast.module.css 的 toastOut 保持一致 */
const TOAST_EXIT = 180

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用')
  return ctx
}

/** 图标用内联 SVG，比 ✓ / ✕ 这类字符更锐利、跨字体也一致 */
function ToastIcon({ type }: { type: ToastType }): JSX.Element {
  if (type === 'success') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.5 12.5l5 5 10-10.5" />
      </svg>
    )
  }
  if (type === 'error') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    )
  }
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
      <path d="M12 8.2v5.2" />
      <circle cx="12" cy="17.2" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function ToastProvider({ children }: { children: React.ReactNode }): JSX.Element {
  const [items, setItems] = useState<ToastItem[]>([])
  // 记录已安排退场的 id，避免同一条提示重复触发退场
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())

  const show = useCallback((message: string, type: ToastType = 'info'): void => {
    const id = Date.now() + Math.random()
    setItems((prev) => [...prev, { id, message, type }])

    // 第一步：到时间后标记 leaving，触发退场动画
    const t1 = setTimeout(() => {
      setItems((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)))
      // 第二步：等退场动画播完再移除节点
      const t2 = setTimeout(() => {
        setItems((prev) => prev.filter((t) => t.id !== id))
        timersRef.current.delete(id)
      }, TOAST_EXIT)
      timersRef.current.set(id, t2)
    }, TOAST_DURATION)
    timersRef.current.set(id, t1)
  }, [])

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      <div className={styles.stack}>
        {items.map((t) => (
          <div
            key={t.id}
            className={`${styles.toast} ${styles[t.type]} ${t.leaving ? styles.leaving : ''}`}
            role="status"
          >
            <span className={styles.icon}>
              <ToastIcon type={t.type} />
            </span>
            <span className={styles.message}>{t.message}</span>
            {/* 底部进度条：直观告诉用户这条提示还剩多久消失，
                比纯静止的卡片更容易让人安心 */}
            {!t.leaving && (
              <span
                className={styles.bar}
                style={{ animationDuration: `${TOAST_DURATION}ms` }}
              />
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
