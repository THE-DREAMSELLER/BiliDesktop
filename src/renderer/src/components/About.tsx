/**
 * 设置页「关于」区块：项目地址 + 手动检查更新。
 *
 * 为什么需要手动检查按钮：自动更新是启动 8 秒后静默检查一次，
 * 之后就不再查了。用户如果开着客户端挂很久，或者想确认「到底
 * 有没有新版本」，没有入口就只能重启应用 —— 这个按钮补上这个缺口。
 *
 * 状态机说明：electron-updater 的检查是异步的，期间要禁用按钮防止
 * 连点；检查完必须给出明确反馈（已是最新 / 发现新版本 / 检查失败），
 * 否则用户不知道点没点上。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateState } from '../../../shared/types'
import { useApp } from '../lib/context'
import styles from './About.module.css'

/** 项目主页 */
const PROJECT_URL = 'https://github.com/THE-DREAMSELLER/BiliDesktop'
/** 问题反馈 */
const ISSUES_URL = 'https://github.com/THE-DREAMSELLER/BiliDesktop/issues'
/** 更新日志 */
const CHANGELOG_URL = 'https://github.com/THE-DREAMSELLER/BiliDesktop/blob/main/CHANGELOG.md'

export function AboutPanel(): JSX.Element {
  const { toast } = useApp()
  const [state, setState] = useState<UpdateState | null>(null)
  const [checking, setChecking] = useState(false)
  /** 手动检查后的结果提示（自动检查不显示，避免启动时打扰） */
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'new' | 'err'; text: string } | null>(null)
  /** 记录这次检查是不是用户手动触发的 —— 只有手动才弹结果提示 */
  const manualRef = useRef(false)

  /* 订阅主进程的更新状态推送。
   * 下载进度、下载完成这些事件都由主进程主动推，这里跟着更新 UI。 */
  useEffect(() => {
    let alive = true
    void window.bili.update.state().then((r) => {
      if (alive && r.ok) setState(r.data)
    })

    const off = window.bili.update.onState((s) => {
      if (!alive) return
      setState(s)
      /* 手动检查的结果用 feedback 展示，避免和自动检查的静默逻辑混淆 */
      if (manualRef.current) {
        if (s.status === 'available') {
          setFeedback({ kind: 'new', text: `发现新版本 v${s.version ?? ''}` })
          manualRef.current = false
          setChecking(false)
        } else if (s.status === 'idle') {
          setFeedback({ kind: 'ok', text: '已是最新版本' })
          manualRef.current = false
          setChecking(false)
        } else if (s.status === 'error') {
          setFeedback({ kind: 'err', text: s.message || '检查更新失败' })
          manualRef.current = false
          setChecking(false)
        }
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const checkNow = useCallback(async (): Promise<void> => {
    if (checking) return
    setChecking(true)
    setFeedback(null)
    manualRef.current = true
    try {
      const r = await window.bili.update.check()
      if (!r.ok) {
        setFeedback({ kind: 'err', text: r.error || '检查更新失败' })
        manualRef.current = false
        setChecking(false)
        return
      }
      /* 主进程可能同步返回结果（比如开发环境直接 unsupported），
       * 这种情况下不会有状态推送，要在这里处理。 */
      const s = r.data
      setState(s)
      if (s.status === 'unsupported') {
        setFeedback({
          kind: 'err',
          text: '开发模式下不检查更新，请使用安装版'
        })
        manualRef.current = false
        setChecking(false)
      } else if (s.status === 'idle') {
        setFeedback({ kind: 'ok', text: '已是最新版本' })
        manualRef.current = false
        setChecking(false)
      } else if (s.status === 'available') {
        setFeedback({ kind: 'new', text: `发现新版本 v${s.version ?? ''}` })
        manualRef.current = false
        setChecking(false)
      } else if (s.status === 'error') {
        setFeedback({ kind: 'err', text: s.message || '检查更新失败' })
        manualRef.current = false
        setChecking(false)
      }
      /* 其余状态（checking / downloading）等推送来收尾 */
    } catch (err) {
      setFeedback({ kind: 'err', text: (err as Error).message })
      manualRef.current = false
      setChecking(false)
    }
  }, [checking])

  /* 兜底：万一主进程既不推送也不返回终态，10 秒后把按钮解锁，
   * 否则按钮会一直卡在「检查中」点不动 */
  useEffect(() => {
    if (!checking) return
    const t = setTimeout(() => {
      setChecking(false)
      manualRef.current = false
      setFeedback((f) => f ?? { kind: 'err', text: '检查超时，请稍后重试' })
    }, 10000)
    return () => clearTimeout(t)
  }, [checking])

  const download = useCallback(async (): Promise<void> => {
    const r = await window.bili.update.download()
    if (!r.ok) toast(r.error || '下载失败', 'error')
  }, [toast])

  const install = useCallback(async (): Promise<void> => {
    await window.bili.update.install()
  }, [])

  const open = useCallback((url: string) => {
    void window.bili.window.openExternal(url)
  }, [])

  const status = state?.status ?? 'idle'
  const busy = checking || status === 'checking'

  return (
    <div className={styles.wrap}>
      {/* ---------- 版本 + 检查更新 ---------- */}
      <div className={styles.versionRow}>
        <div className={styles.versionInfo}>
          <span className={styles.appName}>BiliDesktop</span>
          <span className={styles.version}>v{state?.currentVersion ?? '—'}</span>
        </div>
        <button className={styles.checkBtn} onClick={() => void checkNow()} disabled={busy}>
          <svg
            className={busy ? styles.spin : undefined}
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12a9 9 0 1 1-3.2-6.9" />
            <path d="M21 3.6V9h-5.4" />
          </svg>
          <span>{busy ? '检查中' : '检查更新'}</span>
        </button>
      </div>

      {/* ---------- 检查结果 ---------- */}
      {feedback && (
        <div className={`${styles.feedback} ${styles[feedback.kind]}`}>{feedback.text}</div>
      )}

      {/* ---------- 发现新版本：下载 / 安装 ---------- */}
      {(status === 'available' || status === 'downloading' || status === 'downloaded') && (
        <div className={styles.updateBox}>
          <div className={styles.updateHead}>
            <span className={styles.updateTitle}>
              {status === 'downloaded'
                ? `v${state?.version ?? ''} 已下载完成`
                : `发现新版本 v${state?.version ?? ''}`}
            </span>
            {state?.percent !== undefined && status === 'downloading' && (
              <span className={styles.percent}>{Math.round(state.percent)}%</span>
            )}
          </div>

          {status === 'downloading' && (
            <div className={styles.progressBar}>
              <div
                className={styles.progressFill}
                style={{ width: `${Math.min(100, state?.percent ?? 0)}%` }}
              />
            </div>
          )}

          {status === 'downloaded' ? (
            <button className={styles.primaryBtn} onClick={() => void install()}>
              重启并安装
            </button>
          ) : status === 'downloading' ? (
            <p className={styles.updateHint}>正在下载更新包，请稍候…</p>
          ) : (
            <button className={styles.primaryBtn} onClick={() => void download()}>
              下载更新
            </button>
          )}

          {state?.releaseNotes && (
            <details className={styles.notes}>
              <summary>更新说明</summary>
              <pre className={styles.notesText}>{String(state.releaseNotes).slice(0, 2000)}</pre>
            </details>
          )}
        </div>
      )}

      {/* ---------- 项目链接 ---------- */}
      <div className={styles.links}>
        <button className={styles.link} onClick={() => open(PROJECT_URL)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 .5C5.7.5.5 5.7.5 12a11.5 11.5 0 0 0 7.9 10.9c.6.1.8-.2.8-.6v-2c-3.2.7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.7 1.3 3.4 1 .1-.7.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.8 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.6 4.7 18.6 5 18.6 5c.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.5-2.7 5.5-5.3 5.8.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A11.5 11.5 0 0 0 23.5 12C23.5 5.7 18.3.5 12 .5z" />
          </svg>
          <span>项目主页</span>
        </button>
        <button className={styles.link} onClick={() => open(ISSUES_URL)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9.2" />
            <path d="M12 8v5" />
            <circle cx="12" cy="16.4" r="1.1" fill="currentColor" stroke="none" />
          </svg>
          <span>问题反馈</span>
        </button>
        <button className={styles.link} onClick={() => open(CHANGELOG_URL)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4.5h11l5 5V19.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
            <path d="M15 4.5v5h5" />
            <path d="M8 13h7M8 16.5h4.5" />
          </svg>
          <span>更新日志</span>
        </button>
      </div>

      <p className={styles.footnote}>
        本项目为第三方客户端，与哔哩哔哩官方无关。所有数据来自 B 站公开接口。
      </p>
    </div>
  )
}
