/**
 * 更新提示条。
 *
 * 挂在应用顶层，发现新版本时在右下角浮出一个小卡片。
 * 不用模态框打断用户 —— 追剧/看直播时弹一个必须点掉的框很烦。
 *
 * 状态流转：
 *   available  → 显示「发现新版本」+ 立即更新 / 稍后
 *   downloading→ 显示进度条
 *   downloaded → 显示「重启并安装」
 */
import { useEffect, useState } from 'react'
import type { UpdateState } from '../../../shared/types'
import styles from './UpdateToast.module.css'

export function UpdateToast(): JSX.Element | null {
  const [state, setState] = useState<UpdateState | null>(null)
  /** 用户点了「稍后」，本次会话不再提示 */
  const [dismissed, setDismissed] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const s = await window.bili.update.state()
        if (alive && s.ok) setState(s.data)
      } catch {
        /* 忽略 */
      }
    })()
    const off = window.bili.update.onState((s) => {
      if (alive) setState(s)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  if (!state || dismissed) return null
  // 只有「可更新 / 下载中 / 已下载」这几种状态才显示
  if (
    state.status !== 'available' &&
    state.status !== 'downloading' &&
    state.status !== 'downloaded'
  ) {
    return null
  }

  const startDownload = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.bili.update.download()
    } finally {
      setBusy(false)
    }
  }

  const install = async (): Promise<void> => {
    await window.bili.update.install()
  }

  return (
    <div className={styles.toast}>
      <div className={styles.head}>
        <span className={styles.icon}>🚀</span>
        <div className={styles.headText}>
          {state.status === 'available' && (
            <>
              <b>发现新版本 {state.version}</b>
              <span>当前 {state.currentVersion}</span>
            </>
          )}
          {state.status === 'downloading' && (
            <>
              <b>正在下载更新</b>
              <span>{state.percent ?? 0}%</span>
            </>
          )}
          {state.status === 'downloaded' && (
            <>
              <b>更新已就绪</b>
              <span>重启后生效</span>
            </>
          )}
        </div>
        <button
          className={styles.closeBtn}
          onClick={() => setDismissed(true)}
          title="稍后再说"
          aria-label="关闭"
        >
          ✕
        </button>
      </div>

      {state.status === 'downloading' && (
        <div className={styles.progressTrack}>
          <div className={styles.progressBar} style={{ width: `${state.percent ?? 0}%` }} />
        </div>
      )}

      <div className={styles.actions}>
        {state.status === 'available' && (
          <>
            <button className={styles.primary} disabled={busy} onClick={() => void startDownload()}>
              {busy ? '准备中…' : '立即更新'}
            </button>
            <button className={styles.secondary} onClick={() => setDismissed(true)}>
              稍后
            </button>
          </>
        )}
        {state.status === 'downloading' && (
          <span className={styles.hint}>
            {state.total
              ? `${((state.transferred ?? 0) / 1024 / 1024).toFixed(1)} / ${(
                  state.total /
                  1024 /
                  1024
                ).toFixed(1)} MB`
              : '正在下载…'}
          </span>
        )}
        {state.status === 'downloaded' && (
          <>
            <button className={styles.primary} onClick={() => void install()}>
              重启并安装
            </button>
            <button className={styles.secondary} onClick={() => setDismissed(true)}>
              稍后
            </button>
          </>
        )}
      </div>
    </div>
  )
}
