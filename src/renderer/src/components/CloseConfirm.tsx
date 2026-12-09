/**
 * 关闭确认弹窗（自定义 UI，适配应用风格）。
 * 由主进程在拦截 close 事件时通过 IPC 触发。
 */
import { useEffect, useState } from 'react'
import styles from './CloseConfirm.module.css'

type Action = 'tray' | 'quit'

export function CloseConfirm(): JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const off = window.bili.window.onAskClose(() => {
      setRemember(false)
      setBusy(false)
      setOpen(true)
    })
    return () => {
      off()
    }
  }, [])

  // Esc 取消，Enter 默认最小化到托盘
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        void choose('tray')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, remember])

  const choose = async (action: Action): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await window.bili.window.closeResult({ action, remember })
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className={styles.modal} role="dialog" aria-modal="true">
        <div className={styles.iconWrap}>
          <div className={styles.icon}>⏻</div>
        </div>

        <h2 className={styles.title}>要关闭 BiliDesktop 吗？</h2>
        <p className={styles.desc}>
          可以最小化到系统托盘继续在后台待命，也可以直接退出程序。
        </p>

        <div className={styles.actions}>
          <button className={styles.trayBtn} onClick={() => void choose('tray')} disabled={busy}>
            <span className={styles.btnIcon}>🗕</span>
            <span className={styles.btnText}>
              <strong>最小化到托盘</strong>
              <em>后台保持运行，可从托盘图标恢复</em>
            </span>
          </button>

          <button className={styles.quitBtn} onClick={() => void choose('quit')} disabled={busy}>
            <span className={styles.btnIcon}>⏻</span>
            <span className={styles.btnText}>
              <strong>直接退出</strong>
              <em>结束程序并停止所有播放</em>
            </span>
          </button>
        </div>

        <label className={styles.remember}>
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          <span>记住我的选择，下次不再询问</span>
        </label>

        <button className={styles.cancel} onClick={() => setOpen(false)}>
          取消
        </button>
      </div>
    </div>
  )
}
