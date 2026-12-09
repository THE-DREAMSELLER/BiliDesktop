/**
 * 「不感兴趣」原因选择弹窗。
 * 支持多选：视频本身 / UP 主 / 分区 / 标签（可多选）。
 * 用于右键菜单、视频详情页、刷视频页。
 */
import { useEffect, useState } from 'react'
import type { VideoCard } from '../../../shared/types'
import { useApp } from '../lib/context'
import styles from './NotInterestedDialog.module.css'

interface Props {
  video: Pick<VideoCard, 'bvid' | 'title' | 'owner' | 'tid' | 'tname'>
  onClose: () => void
  /** 应用完成后的回调（如跳转/切下一条） */
  onDone?: () => void
}

export function NotInterestedDialog({ video, onClose, onDone }: Props): JSX.Element {
  const { settings, updateSettings, toast } = useApp()
  const [tags, setTags] = useState<{ id: number; name: string }[]>([])
  const [tagsLoading, setTagsLoading] = useState(true)

  const [pickVideo, setPickVideo] = useState(true)
  const [pickUp, setPickUp] = useState(false)
  const [pickTid, setPickTid] = useState(false)
  const [pickedTags, setPickedTags] = useState<string[]>([])

  // 拉取标签（用于标签多选）
  useEffect(() => {
    let cancelled = false
    setTagsLoading(true)
    void (async () => {
      try {
        const res = await window.bili.tags(video.bvid)
        if (!cancelled && res.ok) setTags(res.data.slice(0, 12))
      } catch {
        /* 忽略 */
      } finally {
        if (!cancelled) setTagsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [video.bvid])

  const toggleTag = (name: string): void => {
    setPickedTags((prev) => (prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]))
  }

  const apply = async (): Promise<void> => {
    const patch: Record<string, unknown> = {}
    // 勾选任一原因时，都把这个视频加入隐藏列表 —— 保证「不感兴趣」立刻生效
    const list = settings.hiddenVideos ?? []
    patch.hiddenVideos = [
      ...list.filter((v) => v.bvid !== video.bvid),
      { bvid: video.bvid, title: video.title, at: Date.now() }
    ]

    if (pickUp) {
      const mids = settings.blockedMids ?? []
      if (!mids.some((m) => m.mid === video.owner.mid)) {
        patch.blockedMids = [...mids, { mid: video.owner.mid, name: video.owner.name }]
      }
    }
    if (pickTid && video.tid != null) {
      const tids = settings.blockedTids ?? []
      const id = String(video.tid)
      if (!tids.some((t) => t.id === id)) {
        patch.blockedTids = [...tids, { id, name: video.tname ?? `分区 ${video.tid}` }]
      }
    }
    if (pickedTags.length > 0) {
      const keywords = settings.blockedKeywords ?? []
      const merged = [...keywords]
      for (const t of pickedTags) if (!merged.includes(t)) merged.push(t)
      patch.blockedKeywords = merged
      // 关键：把被屏蔽标签对应的视频 bvid 也记录下来，
      // 避免"标题里不含该标签"时视频仍然显示
      const hidden = (patch.hiddenVideos as { bvid: string; title: string; at: number }[]) ?? []
      if (!hidden.some((x) => x.bvid === video.bvid)) {
        patch.hiddenVideos = [
          ...hidden,
          { bvid: video.bvid, title: video.title, at: Date.now() }
        ]
      }
    }

    await updateSettings(patch as never)
    toast('已按所选原因屏蔽', 'success')
    onClose()
    onDone?.()
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <div className={styles.header}>
          <h3>不感兴趣</h3>
          <button className={styles.close} onClick={onClose}>
            ✕
          </button>
        </div>
        <p className={styles.desc}>选择原因，将按所选范围减少或屏蔽相关内容：</p>

        <div className={styles.options}>
          <label className={styles.option}>
            <input type="checkbox" checked={pickVideo} onChange={(e) => setPickVideo(e.target.checked)} />
            <span>
              这个视频
              <em className={styles.hint}>{video.title.slice(0, 30)}</em>
            </span>
          </label>

          <label className={styles.option}>
            <input type="checkbox" checked={pickUp} onChange={(e) => setPickUp(e.target.checked)} />
            <span>
              UP 主「{video.owner.name}」
              <em className={styles.hint}>不再推荐该 UP 主的视频</em>
            </span>
          </label>

          {video.tid != null && (
            <label className={styles.option}>
              <input type="checkbox" checked={pickTid} onChange={(e) => setPickTid(e.target.checked)} />
              <span>
                分区「{video.tname ?? video.tid}」
                <em className={styles.hint}>不再推荐该分区的视频</em>
              </span>
            </label>
          )}
        </div>

        <div className={styles.tagSection}>
          <div className={styles.tagTitle}>
            标签（可多选）
            {tagsLoading && <span className={styles.tagLoading}>加载中…</span>}
          </div>
          {tags.length === 0 && !tagsLoading ? (
            <div className={styles.tagEmpty}>该视频暂无标签</div>
          ) : (
            <div className={styles.tagList}>
              {tags.map((t) => (
                <label key={t.id} className={`${styles.tagItem} ${pickedTags.includes(t.name) ? styles.tagPicked : ''}`}>
                  <input
                    type="checkbox"
                    checked={pickedTags.includes(t.name)}
                    onChange={() => toggleTag(t.name)}
                  />
                  {t.name}
                </label>
              ))}
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <button className={styles.cancelBtn} onClick={onClose}>
            取消
          </button>
          <button className={styles.confirmBtn} onClick={() => void apply()}>
            确定
          </button>
        </div>
      </div>
    </div>
  )
}
