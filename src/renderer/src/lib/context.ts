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
  /** 重新拉取下载列表（顺带校验文件是否还在磁盘上） */
  refreshDownloads: () => Promise<void>
  /** 移除一条下载记录（不删除磁盘文件） */
  removeDownload: (id: string) => Promise<void>
  /** 清空所有已结束的下载记录 */
  clearFinishedDownloads: () => Promise<void>
}

export const AppContext = createContext<AppState | null>(null)

export function useApp(): AppState {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp 必须在 AppProvider 内使用')
  return ctx
}
