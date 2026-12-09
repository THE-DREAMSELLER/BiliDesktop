/**
 * 收藏夹选择弹窗：可多选收藏夹、可新建收藏夹。
 */
import { useEffect, useState } from 'react'
import type { FavFolder } from '../../../shared/types'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import styles from './FavPicker.module.css'

interface Props {
  aid: number
  onClose: () => void
  onDone?: () => void
}

export function FavPicker({ aid, onClose, onDone }: Props): JSX.Element {
  const { toast } = useApp()
  const [folders, setFolders] = useState<FavFolder[]>([])
  const [picked, setPicked] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [creating, setCreating] = useState(false)

  const load = async (): Promise<void> => {
    setLoading(true)
    try {
      const list = unwrap(await window.bili.favFolders())
      setFolders(list)
      if (list.length > 0 && picked.length === 0) setPicked([list[0].id])
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (id: number): void => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const createFolder = async (): Promise<void> => {
    const title = newTitle.trim()
    if (!title) return
    setCreating(true)
    try {
      const f = unwrap(await window.bili.favCreate({ title, privacy: 0 }))
      toast('收藏夹已创建', 'success')
      setNewTitle('')
      await load()
      setPicked((prev) => [...prev, f.id])
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setCreating(false)
    }
  }

  const confirm = async (): Promise<void> => {
    if (picked.length === 0) {
      toast('请至少选择一个收藏夹', 'info')
      return
    }
    setBusy(true)
    let success = 0
    for (const mediaId of picked) {
      try {
        unwrap(await window.bili.favVideo({ aid, add: true, mediaId }))
        success++
      } catch {
        /* 单个失败不影响其它 */
      }
    }
    setBusy(false)
    if (success > 0) {
      toast(`已收藏到 ${success} 个收藏夹`, 'success')
      onClose()
      onDone?.()
    } else {
      toast('收藏失败，可能已收藏或达到上限', 'error')
    }
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.header}>
          <h3>收藏到</h3>
          <button className={styles.close} onClick={onClose}>
            ✕
          </button>
        </div>

        {loading ? (
          <div className={styles.loading}>加载收藏夹…</div>
        ) : (
          <>
            {/* 说明这是多选：默认已选中第一个，点其他项是「追加」而非「替换」。
                不写清楚的话用户会以为点了新收藏夹就切换过去了。 */}
            <div className={styles.tip}>可多选，选中多个会同时收藏到多个收藏夹</div>
            <div className={styles.list}>
              {folders.length === 0 && <div className={styles.empty}>还没有收藏夹</div>}
              {folders.map((f) => (
                <label
                  key={f.id}
                  className={`${styles.item} ${picked.includes(f.id) ? styles.itemOn : ''}`}
                >
                  <input type="checkbox" checked={picked.includes(f.id)} onChange={() => toggle(f.id)} />
                  <span className={styles.name}>{f.title}</span>
                  <span className={styles.count}>{f.media_count}</span>
                </label>
              ))}
            </div>
          </>
        )}

        <div className={styles.newRow}>
          <input
            className={styles.input}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void createFolder()}
            placeholder="新建收藏夹名称"
          />
          <button className={styles.newBtn} onClick={() => void createFolder()} disabled={creating}>
            {creating ? '创建中' : '新建'}
          </button>
        </div>

        <div className={styles.footer}>
          <button className={styles.cancelBtn} onClick={onClose}>
            取消
          </button>
          <button className={styles.confirmBtn} onClick={() => void confirm()} disabled={busy}>
            {busy ? '收藏中…' : '确定'}
          </button>
        </div>
      </div>
    </div>
  )
}
