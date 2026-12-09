/**
 * 投币弹窗：可选择投 1 枚或 2 枚，并可勾选「同时点赞」。
 * UI 与软件整体风格一致。
 */
import { useState } from 'react'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import styles from './CoinDialog.module.css'

interface Props {
  aid: number
  /** 已有投币数（用于显示是否已投过） */
  coinCount?: number
  onClose: () => void
  onDone?: (coinCount: number) => void
}

export function CoinDialog({ aid, coinCount = 0, onClose, onDone }: Props): JSX.Element {
  const { toast } = useApp()
  const [count, setCount] = useState<1 | 2>(2)
  const [alsoLike, setAlsoLike] = useState(false)
  const [busy, setBusy] = useState(false)

  const already = coinCount > 0

  const submit = async (): Promise<void> => {
    if (already) {
      toast('这个视频已经投过币了', 'info')
      return
    }
    setBusy(true)
    try {
      unwrap(await window.bili.coin({ aid, multiply: count, alsoLike }))
      toast(`投币成功，已投 ${count} 枚${alsoLike ? '（同时点赞）' : ''}`, 'success')
      onClose()
      onDone?.(count)
    } catch (err) {
      const e = err as Error & { code?: number }
      if (e.code === -401 || e.code === -403) {
        toast('投币被 B 站风控拦截，请在网页版或手机端操作', 'error')
      } else if (e.code === -104) {
        toast('硬币不足', 'error')
      } else if (e.code === 34002) {
        toast('不能给自己投币', 'error')
      } else if (e.code === 34003 || e.code === 34004) {
        toast('投币过于频繁，请稍后再试', 'error')
      } else {
        toast(e.message || '投币失败', 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal} role="dialog" aria-modal="true">
        <div className={styles.iconWrap}>
          <div className={styles.coinIcon}>
            <span className={styles.coinFace}>币</span>
          </div>
        </div>

        <h2 className={styles.title}>{already ? '已经投过币了' : '给这个视频投币'}</h2>
        <p className={styles.desc}>
          {already
            ? `当前已投 ${coinCount} 枚，每个视频最多投 2 枚硬币。`
            : '投币可以鼓励 UP 主创作，每个视频最多投 2 枚。'}
        </p>

        {/* 硬币数量选择 */}
        <div className={styles.countRow}>
          {[1, 2].map((n) => (
            <button
              key={n}
              className={`${styles.countCard} ${count === n ? styles.countCardActive : ''} ${already ? styles.countCardDisabled : ''}`}
              onClick={() => !already && setCount(n as 1 | 2)}
              disabled={already}
            >
              <div className={styles.coinStack}>
                {Array.from({ length: n }).map((_, i) => (
                  <span key={i} className={styles.miniCoin}>
                    币
                  </span>
                ))}
              </div>
              <span className={styles.countLabel}>{n} 枚硬币</span>
            </button>
          ))}
        </div>

        {/* 同时点赞 */}
        <label className={`${styles.likeRow} ${already ? styles.likeRowDisabled : ''}`}>
          <input
            type="checkbox"
            checked={alsoLike}
            onChange={(e) => setAlsoLike(e.target.checked)}
            disabled={already}
          />
          <span className={styles.likeText}>
            <strong>同时点赞</strong>
            <em>投币时顺便给视频点个赞</em>
          </span>
        </label>

        <div className={styles.footer}>
          <button className={styles.cancelBtn} onClick={onClose}>
            取消
          </button>
          <button className={styles.confirmBtn} onClick={() => void submit()} disabled={busy || already}>
            {busy ? '投币中…' : already ? '已投过' : `确认投 ${count} 枚`}
          </button>
        </div>
      </div>
    </div>
  )
}
