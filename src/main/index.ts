/**
 * 主进程入口：创建窗口、注册 IPC、处理全局异常
 */
import { app, BrowserWindow, globalShortcut, Menu, nativeImage, session, shell, Tray } from 'electron'
import {
  appendFile,
  cpSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { dirname, join } from 'path'
import { registerIpcHandlers } from './ipc'
import { getCacheSize, clearCache } from './cacheManager'
import { flushPlayProgress } from './playProgress'
import { initPlugins } from './plugins'
import { initUpdater, setUpdateWindow, stopUpdateTimer } from './updater'
import { applyGithubDnsFix, refreshGithubIpsInBackground } from './githubDns'
import { setProgressCallback } from './download'
import { flushSettings, getSettings } from './settings'
import { IPC } from '../shared/ipc'
import { setCookieStore } from './bili/cookie-store'
import { ElectronCookieStore } from './bili/cookie-electron'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
/** 真正退出（区分「关闭窗口」与「退出应用」） */
let isQuitting = false

/** 最小化到托盘：隐藏窗口并暂停播放 */
function hideToTray(): void {
  if (!mainWindow) return
  // 通知渲染进程暂停所有播放
  mainWindow.webContents.send(IPC.WINDOW_HIDDEN_PAUSE)
  mainWindow.hide()
}

/** 创建系统托盘 */
function createTray(): void {
  if (tray) return
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, 'icon.ico')
    : join(app.getAppPath(), 'build', 'icon.ico')
  let image = nativeImage.createFromPath(iconPath)
  if (image.isEmpty()) image = nativeImage.createEmpty()

  tray = new Tray(image)
  tray.setToolTip('BiliDesktop · 哔哩哔哩桌面客户端')
  const menu = Menu.buildFromTemplate([
    {
      label: '显示主界面',
      click: () => {
        if (!mainWindow) {
          createWindow()
          return
        }
        mainWindow.show()
        mainWindow.focus()
      }
    },
    {
      label: '暂停 / 继续播放',
      click: () => {
        mainWindow?.webContents.send(IPC.WINDOW_TOGGLE_PLAY)
      }
    },
    { type: 'separator' },
    {
      label: '退出 BiliDesktop',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
  tray.on('click', () => {
    if (!mainWindow) {
      createWindow()
      return
    }
    if (mainWindow.isVisible()) {
      hideToTray()
    } else {
      mainWindow.show()
      mainWindow.focus()
    }
  })
  tray.on('double-click', () => {
    if (!mainWindow) {
      createWindow()
      return
    }
    mainWindow.show()
    mainWindow.focus()
  })
}

/**
 * 注册媒体键。
 *
 * 桌面上播放视频时，用户会本能地按键盘上的 播放/暂停 键（或者耳机上的
 * 线控）。原来这些键完全没响应 —— 因为 `globalShortcut` 一处都没用。
 *
 * 用 `globalShortcut` 而不是网页的 MediaSession API，原因是：
 * Electron 里 MediaSession 在窗口失焦时不一定能收到硬件键，
 * 而 globalShortcut 是系统级注册，只要程序在跑就能收到。
 *
 * 注意：这会**独占**这几个键。如果用户在别处（比如网易云）也想要
 * 媒体键，会产生冲突。所以只在应用内确实有播放器在放的时候才有意义，
 * 这里无法判断（主进程不知道渲染进程状态），所以采用「始终注册」，
 * 冲突时由后注册的程序抢到。这是同类桌面客户端（如 YesPlayMusic）
 * 的普遍做法。
 */
function registerMediaKeys(): void {
  /* 重复注册会抛错，先全部注销 */
  unregisterMediaKeys()

  const send = (channel: string): void => {
    /* 窗口被隐藏到托盘时也要能响应 —— 用户按媒体键大概率就是想
     * 暂停后台播放，这时不该因为窗口不可见而忽略。 */
    mainWindow?.webContents.send(channel)
  }

  const keys: Array<[string, string]> = [
    ['MediaPlayPause', IPC.WINDOW_TOGGLE_PLAY],
    ['MediaStop', IPC.WINDOW_TOGGLE_PLAY],
    ['MediaNextTrack', IPC.WINDOW_MEDIA_NEXT],
    ['MediaPreviousTrack', IPC.WINDOW_MEDIA_PREV]
  ]

  for (const [accelerator, channel] of keys) {
    try {
      globalShortcut.register(accelerator, () => send(channel))
    } catch {
      /* 某些键盘/系统不认这些键，忽略即可，不影响其他键 */
    }
  }
}

function unregisterMediaKeys(): void {
  try {
    globalShortcut.unregisterAll()
  } catch {
    /* 退出阶段可能已销毁，忽略 */
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#16181d',
    autoHideMenuBar: true,
    // 完全自绘标题栏：
    // 之前用 titleBarStyle:'hidden' + titleBarOverlay，Windows 会把最小化/最大化/关闭
    // 画成一块独立的不透明色块，而标题栏是半透明+模糊，切换深浅色时两者颜色对不齐，
    // 看起来「右上角按钮和软件不是一个整体」。改为 frame:false 后三个按钮由
    // 渲染进程自绘，与标题栏共用同一层背景，彻底消除接缝。
    // 功能（最小化/最大化/关闭确认/双击最大化/贴边拖拽）由 IPC 与 -webkit-app-region 保证。
    frame: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      // 窗口失焦后不降频，保证后台/切窗时视频继续播放
      backgroundThrottling: false
    }
  })

  // 首帧就绪后再显示，避免白屏闪烁
  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // 外部链接用系统浏览器打开，拦截窗口内跳转
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    if (url.startsWith('file://')) return
    event.preventDefault()
    if (url.startsWith('http')) shell.openExternal(url)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  // 关闭行为：询问 / 最小化到托盘 / 直接退出
  mainWindow.on('close', (e) => {
    if (isQuitting) return
    const settings = getSettings()
    if (settings.closeAction === 'tray') {
      e.preventDefault()
      hideToTray()
      return
    }
    if (settings.closeAction === 'quit') return

    // 用渲染进程的自定义弹窗（适配软件风格），而不是系统原生对话框
    e.preventDefault()
    mainWindow?.webContents.send(IPC.WINDOW_ASK_CLOSE)
  })

  // 自绘标题栏：最大化状态变化时通知渲染进程切换图标。
  // 覆盖所有入口（按钮、双击标题栏、Win+↑、贴边吸附），保证图标始终正确。
  const pushMaximized = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(IPC.WINDOW_MAXIMIZE_CHANGED, mainWindow.isMaximized())
  }
  mainWindow.on('maximize', pushMaximized)
  mainWindow.on('unmaximize', pushMaximized)
  // 全屏（视频页 F11 式全屏）时也应隐藏/恢复自绘按钮区域
  mainWindow.on('enter-full-screen', pushMaximized)
  mainWindow.on('leave-full-screen', pushMaximized)

  // 诊断：窗口创建与加载失败
  mainWindow.on('unresponsive', () => logDiag('窗口无响应'))
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logDiag(`did-fail-load code=${code} desc=${desc} url=${url}`)
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logDiag(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`)
  })
  mainWindow.webContents.on('console-message', (_e, level, message) => {
    /* 只记录 warning(2) / error(3)。
     * 原来把所有 console 都转发进主进程写盘，而 Player 里有十几处
     * console.warn（音频恢复、缓冲看门狗、源失败…），CDN 异常时会
     * 周期性打印，每条都变成一次同步磁盘写，主线程被阻塞时 IPC 响应、
     * 窗口消息全都排队。 */
    if (level >= 2) logDiag(`[renderer:${level}] ${message}`)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    logDiag(`loadURL ${devUrl}`)
    mainWindow.loadURL(devUrl)
  } else {
    const indexPath = join(__dirname, '../renderer/index.html')
    logDiag(`loadFile ${indexPath} exists=${existsSync(indexPath)}`)
    mainWindow.loadFile(indexPath)
  }
}

/**
 * 诊断日志缓冲与刷盘。
 *
 * 原实现用 appendFileSync 每条日志同步写盘 —— 主进程主线程会被磁盘 IO
 * 阻塞，期间 IPC、窗口消息、webContents.send 全部排队。渲染进程的
 * console 又被全量转发，CDN 异常时日志量大，卡顿明显。
 *
 * 改为：内存缓冲 + 1.5 秒批量异步追加，并在文件超过 2MB 时轮转为 .1。
 */
const LOG_MAX_BYTES = 2 * 1024 * 1024
let logBuffer: string[] = []
let logFlushTimer: ReturnType<typeof setTimeout> | null = null

/** 真正落盘（异步） */
function flushLog(): void {
  if (logBuffer.length === 0) return
  const text = logBuffer.join('')
  logBuffer = []
  try {
    const file = join(app.getPath('userData'), 'diag.log')
    // 超过上限就轮转：diag.log → diag.log.1（只保留一份历史）
    try {
      if (existsSync(file) && statSync(file).size > LOG_MAX_BYTES) {
        const bak = `${file}.1`
        if (existsSync(bak)) rmSync(bak, { force: true })
        renameSync(file, bak)
      }
    } catch {
      /* 轮转失败不影响写入 */
    }
    appendFile(file, text, 'utf-8', () => {
      /* 写入失败静默忽略 */
    })
  } catch {
    /* 忽略 */
  }
}

/** 将诊断信息写入日志文件（内存缓冲，批量异步落盘） */
function logDiag(msg: string): void {
  try {
    logBuffer.push(`[${new Date().toISOString()}] ${msg}\n`)
    // 缓冲过大时立刻刷，避免长时间不落盘
    if (logBuffer.length >= 200) {
      flushLog()
      return
    }
    if (logFlushTimer) return
    logFlushTimer = setTimeout(() => {
      logFlushTimer = null
      flushLog()
    }, 1500)
  } catch {
    /* 忽略日志写入失败 */
  }
}

process.on('uncaughtException', (err) => {
  logDiag(`uncaughtException: ${err.stack ?? err.message}`)
})
process.on('unhandledRejection', (reason) => {
  logDiag(`unhandledRejection: ${String(reason)}`)
})

/**
 * 便携模式：把用户数据（登录态/设置/缓存）放到程序目录旁，
 * 这样整个软件文件夹可以直接拷走或移动，不会散落在 C 盘。
 */
function setupPortableUserData(): void {
  try {
    // 开发模式（electron-vite）下不启用，避免污染仓库
    if (!app.isPackaged) return
    const exeDir = dirname(app.getPath('exe'))
    const portableDir = join(exeDir, 'userdata')
    if (!existsSync(portableDir)) mkdirSync(portableDir, { recursive: true })

    // 从旧的 %APPDATA%\bili-desktop 迁移一次（保留登录态）
    const legacy = join(app.getPath('appData'), 'bili-desktop')
    const marker = join(portableDir, '.migrated')
    if (existsSync(legacy) && !existsSync(marker)) {
      try {
        cpSync(legacy, portableDir, { recursive: true, force: false, errorOnExist: false })
        writeFileSync(marker, new Date().toISOString(), 'utf-8')
        logDiag(`已从 ${legacy} 迁移用户数据到 ${portableDir}`)
      } catch (err) {
        logDiag(`用户数据迁移失败: ${String(err)}`)
      }
    }

    app.setPath('userData', portableDir)
    logDiag(`便携模式 userData=${portableDir}`)
  } catch (err) {
    logDiag(`setupPortableUserData 失败: ${String(err)}`)
  }
}

setupPortableUserData()

/** 允许无用户手势自动播放（否则音频元素可能被浏览器策略拦截，表现为"只有画面没声音"或反之） */
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

/**
 * 媒体流加载优化。
 *
 * 刷视频页切换视频时，慢的时候要 2.5 秒才出画，主要耗时在：
 *   DNS 解析 + TLS 握手 + 首个媒体分片请求 + 解码器初始化。
 * 这里只做安全的优化，不改变网络行为。
 */
// 关闭媒体路由相关的探测，减少后台无用请求
app.commandLine.appendSwitch('disable-features', 'MediaRouter')
// 允许媒体自动播放并预加载，避免切换时被策略打断
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// 增大媒体缓存，让预取的首段数据能真正被复用
app.commandLine.appendSwitch('media-cache-size', '52428800')

/** 只允许单实例运行，避免多个窗口争用 Cookie */
logDiag(`startup pid=${process.pid} packaged=${app.isPackaged}`)
if (!app.requestSingleInstanceLock()) {
  logDiag('singleInstanceLock 获取失败，退出')
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  /* 必须在 app ready 之前设置：修复 github.com 的坏 DNS。
   * 不设的话「检查更新」能成功（走 api.github.com），
   * 但「下载更新」必然失败（走 github.com）。
   * 实测：系统 DNS 把 github.com 解析到 20.205.243.166，
   * 该 IP 在当前网络下完全不通，而 20.233.83.145 稳定可用。 */
  applyGithubDnsFix()

  app.whenReady().then(() => {
    // 后台探测更快的 IP，结果缓存给下次启动用
    refreshGithubIpsInBackground()
    // 注入 Electron 实现的 Cookie 存储（桌面端）
    setCookieStore(new ElectronCookieStore())

    // 让 B 站识别为普通浏览器，减少风控
    app.userAgentFallback =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

    // 为发往 B 站的请求补上 Referer（防盗链校验）。
    // 注意：CDN 只补 Referer，不补 Origin —— 给 <video> 请求强行加 Origin
    // 会让部分 CDN 返回 403，进而导致 MEDIA_ERR_SRC_NOT_SUPPORTED。
    session.defaultSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          '*://*.bilivideo.com/*',
          '*://*.bilivideo.cn/*',
          '*://*.bilivideo.net/*',
          '*://*.hdslb.com/*',
          '*://*.bilibili.com/*',
          '*://*.szbdyd.com/*',
          '*://*.mountaintoys.cn/*',
          '*://*.akamaized.net/*',
          '*://*.biliapi.net/*',
          '*://*.biliapi.com/*'
        ]
      },
      (details, callback) => {
        const headers = details.requestHeaders
        headers['Referer'] = 'https://www.bilibili.com/'
        // 只有访问 B 站接口域时才补 Origin（接口需要），CDN 不补
        if (/bilibili\.com|biliapi\.(com|net)/i.test(details.url)) {
          headers['Origin'] = 'https://www.bilibili.com'
        }
        callback({ requestHeaders: headers })
      }
    )

    // 下载进度推送到渲染进程
    setProgressCallback((task) => {
      mainWindow?.webContents.send(IPC.DOWNLOAD_PROGRESS, task)
    })

    /* 插件系统初始化：读取 plugins-data.json（启用状态 + 设置 + 存储），
   * 并扫描 plugins 目录释放内置插件。必须在 registerIpcHandlers 之前，
   * 否则渲染进程一挂载就来查插件列表，会读到空状态。 */
  initPlugins()

  registerIpcHandlers(() => mainWindow)
    createWindow()
    createTray()
    /* 媒体键：播放/暂停、上一集、下一集 */
    registerMediaKeys()
    /* 自动更新：延迟检查，不阻塞启动。
     * 需要主窗口就绪后才有地方推送状态，所以放在 createWindow 之后。 */
    setUpdateWindow(mainWindow)
    initUpdater()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 退出前把 Cookie 刷到磁盘，确保登录态在下次启动时仍然有效
app.on('before-quit', () => {
  isQuitting = true
  /* 注销全局快捷键，否则退出后媒体键一直被系统占用 */
  unregisterMediaKeys()
  /* 停掉定期检查更新的定时器 */
  stopUpdateTimer()
  void session.defaultSession.cookies.flushStore().catch(() => {})
  /* 设置采用延迟合并写盘（250ms），退出前必须强制落盘，
   * 否则「改完设置立刻退出」会丢失最后一次修改。 */
  try {
    flushSettings()
  /* 播放进度是防抖落盘（3 秒），退出前必须强制写完，
   * 否则「看到一半直接关软件」会丢掉最后几秒的进度。 */
  try {
    flushPlayProgress()
  } catch {
    /* 忽略 */
  }
  } catch {
    /* 忽略 */
  }
  // 日志同理：把缓冲区里剩下的内容写完
  try {
    flushLog()
  } catch {
    /* 忽略 */
  }
})
