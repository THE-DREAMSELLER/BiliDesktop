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

/** 定期检查更新的定时器（退出时清理） */
let refreshTimer: ReturnType<typeof setInterval> | null = null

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

/* 仓库信息：与 package.json 的 build.publish 保持一致 */
const OWNER = 'THE-DREAMSELLER'
const REPO = 'BiliDesktop'

/**
 * 候选 feed 列表，按「先官方后镜像」排列。
 *
 * 为什么要先官方：海外用户或企业网络下 github.com 是通的且最快，
 * 走镜像反而慢（镜像要二次回源，实测 23-32 秒）。
 * 为什么要留镜像：国内网络下 github.com 直连超时（实测 DNS 返回的
 * IP 完全不通），此时只有镜像能用 —— 镜像实测能拿到 latest.yml
 * 和安装包，只是慢一些。
 *
 * generic provider 的 url 是「目录」，electron-updater 会请求
 * `${url}/latest.yml`，再按 yml 里的 url 拼 `${url}/<exe>`。
 */
const FEEDS: string[] = [
  /* 官方源：GitHub Releases 的固定最新路径 */
  `https://github.com/${OWNER}/${REPO}/releases/latest/download`,
  /* 镜像源：镜像前缀 + 完整 GitHub URL */
  `https://gh-proxy.com/https://github.com/${OWNER}/${REPO}/releases/latest/download`,
  `https://ghproxy.net/https://github.com/${OWNER}/${REPO}/releases/latest/download`
]

/** 当前使用的 feed 下标 */
let feedIndex = 0

function applyFeed(): void {
  autoUpdater.setFeedURL({
    provider: 'generic',
    url: FEEDS[feedIndex]
  } as never)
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

  // 设置更新源（官方优先，失败自动回退镜像）
  applyFeed()

  /* ------------------------------------------------------------------
   * 更新源：镜像优先
   *
   * 问题：electron-updater 默认从 github.com 下载。但实测当前网络下
   * github.com 直连超时（DNS 返回的 IP 完全不通），而 api.github.com
   * 是通的 —— 结果就是「能查到新版本，但一按下载就失败」。
   *
   * 方案：把 feed 换成 GitHub 加速镜像。镜像会代拉 GitHub 的内容，
   * 国内网络下稳定得多（实测 gh-proxy 下载 latest.yml 4.2 秒、
   * 下载安装包 2 秒，而直连超时）。
   *
   * 关键：必须用 `setFeedURL` 指定 `provider: 'generic'`，把镜像
   * 当成一个普通静态文件服务器。这样 electron-updater 会去
   * `<镜像前缀>/<原始 GitHub URL>` 拿 latest.yml 和 exe，完全绕开
   * 它对 GitHub API 的依赖。
   *
   * 为什么不用 GitHub provider + 自定义 host：electron-updater 的
   * GitHub provider 会走 api.github.com 查 release，再拼
   * github.com 的下载地址 —— 下载那步仍然会超时。
   * ------------------------------------------------------------------ */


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

  /* 之后每 4 小时再查一次。
   *
   * 原来只在启动时查一次，软件挂一整天也不会知道有新版本 ——
   * 而桌面客户端的典型用法恰恰是「开着不关」。
   *
   * 4 小时的依据：
   *   - 版本发布没那么频繁，更密的轮询没意义
   *   - 每次检查要发一次 HTTPS 请求，太频繁会被 GitHub 限流
   *   - 4 小时 = 一天最多 6 次，用户挂一整天也一定能收到
   *
   * 用 `unref()` 让这个定时器不阻止进程退出 ——
   * 否则用户点「退出」后要等定时器跑完才能关掉。
   */
  refreshTimer = setInterval(
    () => {
      void checkForUpdates(true)
    },
    4 * 60 * 60 * 1000
  )
  refreshTimer.unref?.()
}

/** 停止定期检查（应用退出时调用） */
export function stopUpdateTimer(): void {
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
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

  push({ status: 'checking', message: '正在检查更新…' })

  /* 依次尝试各个 feed：官方源失败就换镜像。
   *
   * electron-updater 没有内置的多源回退，而且它的 `error` 事件是
   * 异步抛的 —— `checkForUpdates()` 本身不 reject。所以这里用
   * 「注册一次性监听 + 超时」来判断单次尝试的成败。
   *
   * 注意每次重试都要重新 setFeedURL，否则还是打同一个地址。 */
  let lastError = ''

  for (let i = 0; i < FEEDS.length; i++) {
    feedIndex = i
    applyFeed()

    const result = await attemptCheck(15000)
    if (result === 'ok') return state
    if (result === 'not-available') return state
    lastError = result
  }

  /* 所有源都失败 */
  if (silent) {
    push({ status: 'idle', message: '' })
  } else {
    push({ status: 'error', message: `检查更新失败：${lastError}` })
  }
  return state
}

/**
 * 尝试用当前 feed 检查一次。
 *
 * @returns 'ok' 有新版本 | 'not-available' 已是最新 | 其他字符串为错误信息
 */
function attemptCheck(timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    let settled = false

    const finish = (v: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      autoUpdater.removeListener('update-available', onAvailable)
      autoUpdater.removeListener('update-not-available', onNone)
      autoUpdater.removeListener('error', onError)
      resolve(v)
    }

    const onAvailable = (): void => finish('ok')
    const onNone = (): void => finish('not-available')
    const onError = (err: Error): void => finish(err?.message || '未知错误')

    autoUpdater.once('update-available', onAvailable)
    autoUpdater.once('update-not-available', onNone)
    autoUpdater.once('error', onError)

    const timer = setTimeout(() => finish('连接超时'), timeoutMs)

    void autoUpdater.checkForUpdates().catch((err: Error) => {
      finish(err?.message || '检查失败')
    })
  })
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
