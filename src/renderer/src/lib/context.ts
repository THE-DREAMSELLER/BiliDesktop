/**
 * 应用全局状态（轻量 Context 实现，避免引入额外状态库）
 */
import { createContext, useContext } from 'react'
import type { AppSettings, DownloadTask, UserInfo } from '../../../shared/types'

export interface AppState {
  user: UserInfo | null
  userLoading: boolean
  settings: AppSettings
  downloads: Record<string, DownloadTask>
  /** 全局提示 */
  toast: (message: string, type?: 'info' | 'success' | 'error') => void
  /** 登录弹窗开关 */
  openLogin: () => void
  /** 刷新用户信息 */
  refreshUser: () => Promise<void>
  /** 更新设置 */
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  /** 切换主题（浅色/深色循环） */
  toggleTheme: () => void
}

export const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用')
  return ctx
}
