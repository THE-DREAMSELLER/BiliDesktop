/**
 * 下载管理浮动面板
 */
import { useApp } from '../lib/context'
import { formatBytes, formatSpeed } from '../lib/format'
import { ProgressBar } from './ui'
import styles from './DownloadPanel.module.css'

const STATUS_TEXT: Record<string, string> = {
  queued: '排队中',
  downloading: '下载中',
  merging: '合并中',
  done: '已完成',
  error: '失败'
}

export function DownloadPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { downloads, toast } = useApp()
  const list = Object.values(downloads).sort((a, b) => b.progress - a.progress)

  const openDir = async (filePath?: string): Promise<void> => {
    try {
      await window.bili.download.openDir(filePath)
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  return (
    <>
      <div className={styles.backdrop} onClick={onClose} />
      <div className={styles.panel}>
        <div className={styles.header}>
          <h3>下载任务</h3>
          <div className={styles.headerActions}>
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
                  <button className={styles.miniBtn} onClick={() => openDir(task.filePath)}>
                    打开
                  </button>
                </div>
              )}

              {task.status === 'error' && (
                <div className={styles.errorText}>{task.error ?? '未知错误'}</div>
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
