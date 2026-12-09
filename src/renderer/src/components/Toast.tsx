/**
 * 全局提示组件
 *
 * 动效说明：入场用 toastIn（上浮+轻微放大），退场用 toastOut（淡出+上移）。
 * 退场需要先在状态里标记 leaving，等 CSS 动画播完（180ms）再真正移除，
 * 否则节点会瞬间消失、看不到任何过渡。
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
const TOAST_DURATION = 3200
/** 退场动画时长，需与 Toast.module.css 的 toastOut 保持一致 */
const TOAST_EXIT = 180

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用')
  return ctx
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
          >
            <span className={styles.icon}>
              {t.type === 'success' ? '✓' : t.type === 'error' ? '✕' : 'ℹ'}
            </span>
            <span className={styles.message}>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
