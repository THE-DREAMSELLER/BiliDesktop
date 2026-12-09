/**
 * 私信输入弹窗：在 UP 主页等处快速发私信。
 */
import { useState } from 'react'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import styles from './DmDialog.module.css'

interface Props {
  talkerId: number
  name: string
  onClose: () => void
}

export function DmDialog({ talkerId, name, onClose }: Props): JSX.Element {
  const { toast } = useApp()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const send = async (): Promise<void> => {
    const content = text.trim()
    if (!content) {
      toast('请输入私信内容', 'info')
      return
    }
    setBusy(true)
    try {
      unwrap(await window.bili.msgSend({ talkerId, text: content }))
      toast(`已发送给 ${name}`, 'success')
      onClose()
    } catch (err) {
      const e = err as Error & { code?: number }
      if (e.code === -101) toast('请先登录', 'error')
      else if (/隐私|设置/.test(e.message)) toast('对方设置了私信权限，无法发送', 'error')
      else toast(e.message || '发送失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal} role="dialog" aria-modal="true">
        <div className={styles.header}>
          <h3>发送私信</h3>
          <button className={styles.close} onClick={onClose}>
            ✕
          </button>
        </div>
        <p className={styles.to}>收件人：{name}</p>

        <textarea
          className={styles.input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send()
            }
          }}
          placeholder="说点什么…（Enter 发送，Shift+Enter 换行）"
          rows={5}
          autoFocus
        />

        <div className={styles.footer}>
          <button className={styles.cancelBtn} onClick={onClose}>
            取消
          </button>
          <button className={styles.sendBtn} onClick={() => void send()} disabled={busy || !text.trim()}>
            {busy ? '发送中…' : '发送'}
          </button>
        </div>
      </div>
    </div>
  )
}
