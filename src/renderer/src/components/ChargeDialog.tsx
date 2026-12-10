/**
 * 站内充电弹窗。
 *
 * 为什么做这个：原来「去充电」直接 openExternal 跳浏览器，用户要在
 * 网页里登录、找充电入口、再回来 —— 体验割裂。B 站的 B 币充电接口
 * 在客户端里可以直接调用，所以做成站内弹窗。
 *
 * 失败兜底：接口不可用（风控、接口变更、B 币余额不足且无法在站内充值）
 * 时，仍然提供「在浏览器打开」按钮，不让用户卡死。
 */
import { useCallback, useEffect, useState } from 'react'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import styles from './ChargeDialog.module.css'

interface Props {
  /** 目标 UP 主 mid */
  upMid: number
  /** UP 主昵称（展示用） */
  upName: string
  /** 视频 aid —— 传了就是「视频充电」，不传是「空间充电」 */
  aid?: number
  onClose: () => void
  /** 充电成功回调 */
  onDone?: () => void
}

/** 常用充电档位（B 站限制 2~9999 B 币） */
const PRESETS = [2, 5, 10, 30, 50, 100]

export function ChargeDialog({ upMid, upName, aid, onClose, onDone }: Props): JSX.Element {
  const { toast } = useApp()
  const [bpNum, setBpNum] = useState(10)
  const [custom, setCustom] = useState('')
  const [balance, setBalance] = useState<number | null>(null)
  const [loadingBalance, setLoadingBalance] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  /* 打开时先查 B 币余额。
   * B 站没有公开的余额接口，查不到是正常情况（返回 null）——
   * 此时不阻断充电，只是不显示余额，由服务端在支付时校验。 */
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const r = await window.bili.charge.balance()
        if (!cancelled && r.ok) setBalance(r.data)
      } catch {
        if (!cancelled) setBalance(null)
      } finally {
        if (!cancelled) setLoadingBalance(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const effectiveNum = custom ? Number(custom) : bpNum

  const submit = useCallback(async (): Promise<void> => {
    const n = Number(effectiveNum)
    if (!Number.isFinite(n) || n < 2) {
      setError('充电数量至少 2 B 币')
      return
    }
    if (n > 9999) {
      setError('单次充电最多 9999 B 币')
      return
    }
    if (balance != null && n > balance) {
      setError(`B 币余额不足（当前 ${balance}），请先到 B 站充值`)
      return
    }

    setBusy(true)
    setError('')
    try {
      const r = unwrap(await window.bili.charge.pay({ upMid, bpNum: n, aid }))
      setDone(true)
      toast(`充电成功：${r.bpNum} B 币`, 'success')
      // 余额本地扣减，避免用户连续充电时看到旧数字
      setBalance((b) => (b == null ? b : Math.max(0, b - r.bpNum)))
      onDone?.()
    } catch (err) {
      setError((err as Error).message || '充电失败')
    } finally {
      setBusy(false)
    }
  }, [effectiveNum, balance, upMid, aid, toast, onDone])

  return (
    <div className={styles.mask} onClick={onClose}>
      <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
        <div className={styles.head}>
          <span className={styles.headIcon}>⚡</span>
          <div className={styles.headText}>
            <h3>给「{upName}」充电</h3>
            <p>{aid ? '视频充电' : '空间充电'} · 使用 B 币</p>
          </div>
          <button className={styles.closeBtn} onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>

        {done ? (
          <div className={styles.doneBox}>
            <div className={styles.doneIcon}>🎉</div>
            <h4>充电成功</h4>
            <p>感谢你对 UP 主的支持！充电专属内容现在可以观看了。</p>
            <button className={styles.primaryBtn} onClick={onClose}>
              知道了
            </button>
          </div>
        ) : (
          <>
            <div className={styles.balanceRow}>
              <span>B 币余额</span>
              <b>
                {loadingBalance
                  ? '查询中…'
                  : balance == null
                    ? '需到 B 站查看'
                    : `${balance} B 币`}
              </b>
            </div>

            <div className={styles.section}>
              <div className={styles.sectionLabel}>选择金额</div>
              <div className={styles.presets}>
                {PRESETS.map((n) => (
                  <button
                    key={n}
                    className={`${styles.preset} ${!custom && bpNum === n ? styles.presetOn : ''}`}
                    onClick={() => {
                      setBpNum(n)
                      setCustom('')
                      setError('')
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <div className={styles.customRow}>
                <span>自定义</span>
                <input
                  className={styles.customInput}
                  type="number"
                  min={2}
                  max={9999}
                  placeholder="2 ~ 9999"
                  value={custom}
                  onChange={(e) => {
                    setCustom(e.target.value)
                    setError('')
                  }}
                />
                <span className={styles.unit}>B 币</span>
              </div>
            </div>

            {error && <div className={styles.errorBox}>{error}</div>}

            <div className={styles.foot}>
              <button
                className={styles.primaryBtn}
                disabled={busy}
                onClick={() => void submit()}
              >
                {busy ? '处理中…' : `确认充电 ${Number.isFinite(Number(effectiveNum)) ? Number(effectiveNum) : 0} B 币`}
              </button>
              <button
                className={styles.secondaryBtn}
                onClick={() =>
                  void window.bili.window.openExternal(
                    `https://space.bilibili.com/${upMid}/upower`
                  )
                }
              >
                去浏览器充值/充电
              </button>
            </div>

            <p className={styles.tip}>
              B 币余额不足时请先到 B 站充值。充电后即可观看该 UP 主的充电专属内容。
            </p>
          </>
        )}
      </div>
    </div>
  )
}
