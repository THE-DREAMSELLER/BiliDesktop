/**
 * App 根组件：路由 + 全局状态 + 主题
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import type { AppSettings, DownloadTask, UserInfo } from '../../shared/types'
import { AppContext, type AppState } from './lib/context'
import { unwrap } from './lib/format'
import { loadEnabledPlugins } from './lib/pluginRuntime'
import { useToast, ToastProvider } from './components/Toast'
import { Layout } from './components/Layout'
import { CloseConfirm } from './components/CloseConfirm'
import { UpdateToast } from './components/UpdateToast'
import { Spinner } from './components/ui'
// 首屏页面保持静态导入；其余见下方 lazy() 声明
import { HomePage } from './pages/Home'

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  downloadDir: '',
  preferQuality: 80,
  danmakuEnabled: true,
  danmakuOpacity: 0.9
}


const PopularPage = lazy(() => import('./pages/Popular').then((m) => ({ default: m.PopularPage })))
const RegionsPage = lazy(() => import('./pages/Regions').then((m) => ({ default: m.RegionsPage })))
const FeedPage = lazy(() => import('./pages/Feed').then((m) => ({ default: m.FeedPage })))
const SearchPage = lazy(() => import('./pages/Search').then((m) => ({ default: m.SearchPage })))
const HistoryPage = lazy(() => import('./pages/History').then((m) => ({ default: m.HistoryPage })))
const FavoritesPage = lazy(() =>
  import('./pages/Favorites').then((m) => ({ default: m.FavoritesPage }))
)
const ToViewPage = lazy(() => import('./pages/ToView').then((m) => ({ default: m.ToViewPage })))
const ProfilePage = lazy(() => import('./pages/Profile').then((m) => ({ default: m.ProfilePage })))
const MessagePage = lazy(() => import('./pages/Message').then((m) => ({ default: m.MessagePage })))
const VideoPage = lazy(() => import('./pages/Video').then((m) => ({ default: m.VideoPage })))
const UpSpacePage = lazy(() => import('./pages/UpSpace').then((m) => ({ default: m.UpSpacePage })))
const SettingsPage = lazy(() =>
  import('./pages/Settings').then((m) => ({ default: m.SettingsPage }))
)
const FollowingPage = lazy(() =>
  import('./pages/Following').then((m) => ({ default: m.FollowingPage }))
)
const DynamicDetailPage = lazy(() =>
  import('./pages/DynamicDetail').then((m) => ({ default: m.DynamicDetailPage }))
)
const PlaylistPage = lazy(() =>
  import('./pages/Playlist').then((m) => ({ default: m.PlaylistPage }))
)
const LivePage = lazy(() => import('./pages/Live').then((m) => ({ default: m.LivePage })))

/** 懒加载页面的加载中占位 */
function PageFallback(): JSX.Element {
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '50vh' }}>
      <Spinner size={30} />
    </div>
  )
}

function AppInner(): JSX.Element {
  const { show } = useToast()
  const [user, setUser] = useState<UserInfo | null>(null)
  const [userLoading, setUserLoading] = useState(true)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [downloads, setDownloads] = useState<Record<string, DownloadTask>>({})

  /* ---------- 读取设置 ---------- */
  useEffect(() => {
    void (async () => {
      try {
        const s = unwrap(await window.bili.settings.get())
        setSettings(s)
      } catch {
        /* 使用默认值 */
      }
    })()
  }, [])

  /* ---------- 应用主题 ---------- */
  useEffect(() => {
    const resolveTheme = (): 'light' | 'dark' => {
      if (settings.theme === 'system') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      }
      return settings.theme
    }

    const apply = (): void => {
      const theme = resolveTheme()
      document.documentElement.dataset.theme = theme

      // 注意：窗口按钮已改为渲染进程自绘（main 里 frame:false），
      // 它们跟随 CSS 变量自动变色，无需再同步原生 overlay 配色。
      // 这里保留调用仅用于旧版本兼容（新版本主进程会直接返回 false）。
      void window.bili.window
        .setOverlay({
          color: theme === 'dark' ? '#1b1e24' : '#ffffff',
          symbolColor: theme === 'dark' ? '#e7e9ec' : '#18191c'
        })
        .catch(() => {})
    }
    apply()

    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (): void => {
      if (settings.theme === 'system') apply()
    }
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [settings.theme])

  /* ---------- 拉取用户信息 ---------- */
  const refreshUser = useCallback(async (): Promise<void> => {
    setUserLoading(true)
    try {
      const info = unwrap(await window.bili.login.nav())
      setUser(info)
    } catch {
      setUser(null)
    } finally {
      setUserLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshUser()
  }, [refreshUser])

  /* ---------- 加载插件 ----------
   * 插件在渲染进程里执行，需要在应用挂载后加载。
   * 失败不影响主流程。 */
  useEffect(() => {
    void loadEnabledPlugins()
  }, [])

  /* ---------- 监听登录状态变化 ---------- */
  useEffect(() => {
    const off = window.bili.login.onEvent(() => void refreshUser())
    return off
  }, [refreshUser])

  /* ---------- 监听下载进度 ---------- */
  useEffect(() => {
    const off = window.bili.download.onProgress((task) => {
      setDownloads((prev) => ({ ...prev, [task.id]: task }))
    })
    return off
  }, [])

  /* ---------- 下载任务列表（含文件存在性校验） ----------
   * 打开下载面板时会重新拉一次：主进程顺带检查每个已完成任务的文件
   * 是否还在磁盘上，不在就标成 missing。这样用户删了文件后能立刻看到
   * 状态变化，而不是一直显示「已完成」。 */
  const refreshDownloads = useCallback(async (): Promise<void> => {
    try {
      const list = unwrap(await window.bili.download.list())
      const next: Record<string, DownloadTask> = {}
      for (const t of list) next[t.id] = t
      setDownloads(next)
    } catch {
      /* 拉取失败时保留现有列表 */
    }
  }, [])

  const removeDownload = useCallback(
    async (id: string): Promise<void> => {
      try {
        unwrap(await window.bili.download.remove(id))
        setDownloads((prev) => {
          const next = { ...prev }
          delete next[id]
          return next
        })
      } catch {
        /* 忽略 */
      }
    },
    []
  )

  const clearFinishedDownloads = useCallback(async (): Promise<void> => {
    try {
      unwrap(await window.bili.download.clearFinished())
      setDownloads((prev) => {
        const next: Record<string, DownloadTask> = {}
        for (const [id, t] of Object.entries(prev)) {
          if (t.status === 'queued' || t.status === 'downloading' || t.status === 'merging') {
            next[id] = t
          }
        }
        return next
      })
    } catch {
      /* 忽略 */
    }
  }, [])

  /* ---------- 设置更新 ---------- */
  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<void> => {
      setSettings((prev) => ({ ...prev, ...patch }))
      try {
        const saved = unwrap(await window.bili.settings.set(patch))
        setSettings(saved)
      } catch {
        /* 乐观更新已生效 */
      }
    },
    []
  )

  /* ---------- 主题切换 ---------- */
  const toggleTheme = useCallback((): void => {
    const current =
      settings.theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : settings.theme
    void updateSettings({ theme: current === 'dark' ? 'light' : 'dark' })
  }, [settings.theme, updateSettings])

  /* ---------- 托盘联动：隐藏到托盘时暂停播放 ---------- */
  useEffect(() => {
    const offHidden = window.bili.window.onHiddenPause(() => {
      // 暂停页面上所有正在播放的媒体
      document.querySelectorAll<HTMLMediaElement>('video,audio').forEach((el) => {
        try {
          if (!el.paused) el.pause()
        } catch {
          /* 忽略 */
        }
      })
      // 通知播放器组件同步 UI 状态
      window.dispatchEvent(new CustomEvent('bili:pause-all'))
    })

    const offToggle = window.bili.window.onTogglePlay(() => {
      const media = Array.from(document.querySelectorAll<HTMLMediaElement>('video,audio')).filter(
        (el) => el.readyState > 0 && !el.ended
      )
      const hasPlaying = media.some((el) => !el.paused)
      if (hasPlaying) {
        media.forEach((el) => el.pause())
        window.dispatchEvent(new CustomEvent('bili:pause-all'))
      } else {
        // 只恢复主视频，音频轨由播放器内部自行同步
        const main = document.querySelector<HTMLVideoElement>('video')
        void main?.play().catch(() => {})
        window.dispatchEvent(new CustomEvent('bili:resume-play'))
      }
    })

    return () => {
      offHidden()
      offToggle()
    }
  }, [])

  const state: AppState = useMemo(
    () => ({
      user,
      userLoading,
      settings,
      downloads,
      toast: show,
      openLogin: () => {
        // 由 Layout 内部状态控制的弹窗，这里通过自定义事件触发
        window.dispatchEvent(new CustomEvent('bili:open-login'))
      },
      refreshUser,
      updateSettings,
      toggleTheme,
      refreshDownloads,
      removeDownload,
      clearFinishedDownloads
    }),
    [
      user,
      userLoading,
      settings,
      downloads,
      show,
      refreshUser,
      updateSettings,
      toggleTheme,
      refreshDownloads,
      removeDownload,
      clearFinishedDownloads
    ]
  )

  return (
    <AppContext.Provider value={state}>
      <HashRouter>
        <Suspense fallback={<PageFallback />}>
          <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/popular" element={<PopularPage />} />
            <Route path="/regions" element={<RegionsPage />} />
            <Route path="/feed" element={<FeedPage />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/favorites" element={<FavoritesPage />} />
            <Route path="/toview" element={<ToViewPage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/message" element={<MessagePage />} />
            <Route path="/video/:bvid" element={<VideoPage />} />
            <Route path="/up/:mid" element={<UpSpacePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/following" element={<FollowingPage />} />
            <Route path="/dynamic/:id" element={<DynamicDetailPage />} />
            <Route path="/playlist" element={<PlaylistPage />} />
            <Route path="/live" element={<LivePage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
                  </Routes>
        </Suspense>
        {/* 全局关闭确认弹窗 */}
        <CloseConfirm />
        {/* 自动更新提示（右下角浮层） */}
        <UpdateToast />
      </HashRouter>
    </AppContext.Provider>
  )
}

export default function App(): JSX.Element {
  return (
    <ToastProvider>
      <AppInner />
    </ToastProvider>
  )
}
