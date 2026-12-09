/**
 * 下载管理浮动面板
 */
import { useEffect } from 'react'
import { useApp } from '../lib/context'
import { formatBytes, formatSpeed } from '../lib/format'
import { ProgressBar } from './ui'
import styles from './DownloadPanel.module.css'

const STATUS_TEXT: Record<string, string> = {
  queued: '排队中',
  downloading: '下载中',
  merging: '合并中',
  done: '已完成',
  error: '失败',
  missing: '文件已丢失'
}

export function DownloadPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { downloads, toast, refreshDownloads, removeDownload, clearFinishedDownloads } = useApp()

  /* 打开面板时重新校验一次：用户可能在资源管理器里删了文件。
   * 不校验的话会一直显示「已完成」，点「打开」毫无反应。 */
  useEffect(() => {
    void refreshDownloads()
  }, [refreshDownloads])

  // 进行中的排前面，已结束的按标题排
  const list = Object.values(downloads).sort((a, b) => {
    const rank = (s: string): number =>
      s === 'downloading' ? 0 : s === 'merging' ? 1 : s === 'queued' ? 2 : 3
    const d = rank(a.status) - rank(b.status)
    return d !== 0 ? d : a.title.localeCompare(b.title, 'zh')
  })

  const activeCount = list.filter(
    (t) => t.status === 'downloading' || t.status === 'merging' || t.status === 'queued'
  ).length
  const finishedCount = list.length - activeCount

  const openDir = async (filePath?: string): Promise<void> => {
    try {
      await window.bili.download.openDir(filePath)
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  const handleRemove = async (id: string): Promise<void> => {
    await removeDownload(id)
    toast('已移除下载记录', 'success')
  }

  const handleClearFinished = async (): Promise<void> => {
    await clearFinishedDownloads()
    toast('已清空已结束的任务', 'success')
  }

  return (
    <>
      <div className={styles.backdrop} onClick={onClose} />
      <div className={styles.panel}>
        <div className={styles.header}>
          <h3>
            下载任务
            {activeCount > 0 && <span className={styles.activeBadge}>{activeCount}</span>}
          </h3>
          <div className={styles.headerActions}>
            {finishedCount > 0 && (
              <button className={styles.textBtn} onClick={() => void handleClearFinished()}>
                清空已结束
              </button>
            )}
            <button className={styles.textBtn} onClick={() => openDir()}>
              打开目录
            </button>
            <button className={styles.closeBtn} onClick={onClose}>
              ✕
            </button>
          </div>
        </div>

        <div className={styles.list}>
          {list.length === 0 && <div className={styles.empty}>暂无下载任务</div>}
          {list.map((task) => (
            <div key={task.id} className={styles.item}>
              <div className={styles.itemTop}>
                <span className={styles.title} title={task.title}>
                  {task.title}
                </span>
                <span className={`${styles.status} ${styles[task.status]}`}>
                  {STATUS_TEXT[task.status] ?? task.status}
                </span>
              </div>

              {(task.status === 'downloading' || task.status === 'merging') && (
                <>
                  <ProgressBar value={task.progress} />
                  <div className={styles.meta}>
                    <span>
                      {formatBytes(task.receivedBytes)} / {formatBytes(task.totalBytes)}
                    </span>
                    <span>{formatSpeed(task.speed)}</span>
                  </div>
                </>
              )}

              {task.status === 'done' && (
                <div className={styles.doneRow}>
                  <span className={styles.doneText}>
                    {task.quality} · {formatBytes(task.receivedBytes)}
                  </span>
                  <div className={styles.rowActions}>
                    <button className={styles.miniBtn} onClick={() => openDir(task.filePath)}>
                      打开
                    </button>
                    <button
                      className={styles.miniGhostBtn}
                      onClick={() => void handleRemove(task.id)}
                      title="移除记录（不删除文件）"
                    >
                      移除
                    </button>
                  </div>
                </div>
              )}

              {task.status === 'missing' && (
                <div className={styles.missingRow}>
                  <span className={styles.missingText}>文件已被删除或移动，记录已失效</span>
                  <div className={styles.rowActions}>
                    <button
                      className={styles.miniGhostBtn}
                      onClick={() => void handleRemove(task.id)}
                    >
                      清除记录
                    </button>
                  </div>
                </div>
              )}

              {task.status === 'error' && (
                <>
                  <div className={styles.errorText}>{task.error ?? '未知错误'}</div>
                  <div className={styles.rowActions}>
                    <button
                      className={styles.miniGhostBtn}
                      onClick={() => void handleRemove(task.id)}
                    >
                      移除
                    </button>
                  </div>
                </>
              )}

              {task.error && task.status === 'done' && (
                <div className={styles.warnText}>{task.error}</div>
              )}

              {(task.status === 'downloading' || task.status === 'merging') && (
                <button
                  className={styles.cancelBtn}
                  onClick={() => window.bili.download.cancel(task.id)}
                >
                  取消
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
