/**
 * 渲染异常兜底。
 *
 * 为什么需要：B 站接口字段变动频繁，任一页面在渲染时访问了不存在的
 * 字段（例如 detail.owner.name 而 owner 缺失）就会抛错。没有 ErrorBoundary
 * 时 React 会卸载整棵树 —— 用户看到的是**整个窗口白屏**，只能强杀进程，
 * 且看不到任何错误信息。
 *
 * 有了边界后：错误被限制在出错的路由内，展示可读提示 + 重试 + 复制错误，
 * 其他页面仍可正常使用。
 */
import { Component, type ErrorInfo, type ReactNode } from 'react'
import styles from './ErrorBoundary.module.css'

interface Props {
  children: ReactNode
  /** 变化时自动重置错误状态（通常传当前路由 pathname） */
  resetKey?: string
}

interface State {
  error: Error | null
  info: string
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: '' }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ info: info.componentStack ?? '' })
    // 打到控制台，主进程会转发到 diag.log，便于事后排查
    console.error('[ErrorBoundary]', error.message, info.componentStack)
  }

  /** 路由切换时清除错误，让用户能离开出错的页面 */
  componentDidUpdate(prevProps: Props): void {
    if (this.props.resetKey !== prevProps.resetKey && this.state.error) {
      this.setState({ error: null, info: '' })
    }
  }

  private copyError = (): void => {
    const e = this.state.error
    const text = `错误: ${e?.message ?? '未知'}\n\n堆栈:\n${e?.stack ?? ''}\n\n组件栈:\n${this.state.info}`
    void navigator.clipboard.writeText(text).catch(() => {
      /* 剪贴板不可用时忽略 */
    })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <div className={styles.wrap}>
        <div className={styles.card}>
          <div className={styles.icon}>⚠️</div>
          <h2 className={styles.title}>页面出错了</h2>
          <p className={styles.desc}>
            这个页面在渲染时遇到了问题。你可以重新加载，或返回首页继续使用其他功能。
          </p>
          <pre className={styles.detail}>{error.message || '未知错误'}</pre>
          <div className={styles.actions}>
            <button className={styles.primary} onClick={() => this.setState({ error: null, info: '' })}>
              重试
            </button>
            <button
              className={styles.secondary}
              onClick={() => {
                window.location.hash = '#/'
                this.setState({ error: null, info: '' })
              }}
            >
              返回首页
            </button>
            <button className={styles.secondary} onClick={this.copyError}>
              复制错误信息
            </button>
          </div>
        </div>
      </div>
    )
  }
}
