/**
 * 自动更新。
 *
 * 用 electron-updater（依赖 GitHub Releases 的 latest.yml）。
 * GitHub Actions 打包时会自动生成 latest.yml 并上传到 Release，
 * 所以只要发布 Release，客户端就能检测到新版本。
 *
 * 设计要点：
 *   - **不自动下载**：先只检查版本，把「发现新版本」告诉界面，
 *     由用户决定是否下载。追剧时后台突然吃满带宽很烦。
 *   - **下载进度要能显示**：几百 MB 的包，没有进度条用户会以为卡死。
 *   - **静默失败**：更新检查失败绝不能弹错误打扰用户 ——
 *     网络波动、GitHub 被墙都很常见，静默跳过就好。
 */

import { app, BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/types'

/** 当前更新状态（主进程侧维护，供界面查询） */
let state: UpdateState = {
  status: 'idle',
  currentVersion: app.getVersion()
}

/** 主窗口引用，用于推送状态 */
let win: BrowserWindow | null = null

/** 是否已初始化（避免重复注册事件） */
let inited = false

export function setUpdateWindow(w: BrowserWindow | null): void {
  win = w
}

function push(next: Partial<UpdateState>): void {
  state = { ...state, ...next, currentVersion: app.getVersion() }
  try {
    win?.webContents.send('update:state', state)
  } catch {
    /* 窗口已销毁，忽略 */
  }
}

export function getUpdateState(): UpdateState {
  return state
}

/** 初始化更新器（应用就绪后调用一次） */
export function initUpdater(): void {
  if (inited) return
  inited = true

  /* 只在打包版启用。
   * 开发模式下 electron-updater 会因为没有 app-update.yml 报错，
   * 而且开发时也不需要更新。 */
  if (!app.isPackaged) {
    state = { status: 'unsupported', currentVersion: app.getVersion() }
    return
  }

  // 不自动下载，由用户确认
  autoUpdater.autoDownload = false
  // 退出时自动安装已下载的更新
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    push({ status: 'checking', message: '正在检查更新…' })
  })

  autoUpdater.on('update-available', (info) => {
    push({
      status: 'available',
      version: info.version,
      releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '',
      message: `发现新版本 ${info.version}`
    })
  })

  autoUpdater.on('update-not-available', () => {
    push({ status: 'idle', message: '已是最新版本', version: undefined })
  })

  autoUpdater.on('download-progress', (p) => {
    push({
      status: 'downloading',
      percent: Math.round(p.percent * 10) / 10,
      transferred: p.transferred,
      total: p.total,
      bytesPerSecond: p.bytesPerSecond
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    push({
      status: 'downloaded',
      version: info.version,
      message: '更新已下载，重启后生效'
    })
  })

  autoUpdater.on('error', (err) => {
    /* 静默处理：网络失败、GitHub 不可达都很常见，
     * 不该因为这个给用户弹错误框。 */
    push({ status: 'error', message: err?.message || '检查更新失败' })
  })

  /* 启动后延迟 8 秒检查一次：避开启动时的接口请求高峰，
   * 也让首屏更快出来。 */
  setTimeout(() => {
    void checkForUpdates(true)
  }, 8000)
}

/**
 * 检查更新。
 *
 * @param silent 静默模式：失败不改变可见状态（用于启动时的自动检查）
 */
export async function checkForUpdates(silent = false): Promise<UpdateState> {
  if (!app.isPackaged) {
    state = { status: 'unsupported', currentVersion: app.getVersion() }
    return state
  }
  if (state.status === 'checking' || state.status === 'downloading') return state

  try {
    push({ status: 'checking', message: '正在检查更新…' })
    await autoUpdater.checkForUpdates()
  } catch (err) {
    const msg = (err as Error)?.message || '检查更新失败'
    if (silent) {
      // 静默模式下退回 idle，不打扰用户
      push({ status: 'idle', message: '' })
    } else {
      push({ status: 'error', message: msg })
    }
  }
  return state
}

/** 开始下载更新 */
export async function downloadUpdate(): Promise<UpdateState> {
  if (state.status !== 'available') return state
  try {
    push({ status: 'downloading', percent: 0 })
    await autoUpdater.downloadUpdate()
  } catch (err) {
    push({ status: 'error', message: (err as Error)?.message || '下载更新失败' })
  }
  return state
}

/** 退出并安装已下载的更新 */
export function quitAndInstall(): void {
  if (state.status !== 'downloaded') return
  // isSilent=false, isForceRunAfter=true：装完自动重启
  autoUpdater.quitAndInstall(false, true)
}
