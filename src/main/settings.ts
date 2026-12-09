/**
 * 应用设置持久化：存放在 userData 目录下的 settings.json
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AppSettings } from '../shared/types'

const DEFAULTS: AppSettings = {
  theme: 'system',
  downloadDir: '',
  // 127 = 优先最高画质（B 站 qn=127 表示 8K/最高，实际取可用最高）
  preferQuality: 127,
  danmakuEnabled: true,
  danmakuOpacity: 0.9,
  showProgressThumbnail: true,
  danmakuArea: 0.75,
  danmakuFontScale: 1,
  danmakuSpeed: 1,
  sidebarCollapsed: false,
  hiResAudio: true,
  closeAction: 'ask',
  blockedTids: [],
  blockedKeywords: [],
  blockedMids: [],
  hiddenVideos: []
}

let cached: AppSettings | null = null

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

/** 默认下载目录：用户"下载"文件夹下的 BiliDesktop */
function defaultDownloadDir(): string {
  try {
    return join(app.getPath('downloads'), 'BiliDesktop')
  } catch {
    return join(app.getPath('userData'), 'downloads')
  }
}

export function getSettings(): AppSettings {
  if (cached) return cached

  try {
    const file = settingsPath()
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Partial<AppSettings>
      cached = { ...DEFAULTS, ...parsed }
      if (!cached.downloadDir) cached.downloadDir = defaultDownloadDir()
      return cached
    }
  } catch {
    /* 读取失败则使用默认值 */
  }

  cached = { ...DEFAULTS, downloadDir: defaultDownloadDir() }
  return cached
}

/**
 * 延迟写盘的定时器。
 *
 * 为什么需要：设置页的滑块（弹幕不透明度 step 0.05、速度、字号等）
 * 用 onChange 触发 updateSettings，拖一次滑块就是十几次 IPC + 十几次
 * writeFileSync（同步阻塞主线程）。合并成「最后一次变更后 250ms 落盘」，
 * 拖动过程中只在内存里更新，松手后才真正写一次文件。
 *
 * 内存状态（cached）始终是同步更新的，所以读取方永远拿到最新值。
 */
let flushTimer: ReturnType<typeof setTimeout> | null = null

/** 立即把当前内存设置写入磁盘（退出前 / 强制保存时用） */
export function flushSettings(): void {
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (!cached) return
  try {
    const dir = app.getPath('userData')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify(cached, null, 2), 'utf-8')
  } catch {
    /* 写入失败不影响内存状态 */
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patch }
  cached = next
  // 合并短时间内的多次写入（滑块拖动场景）
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushSettings()
  }, 250)
  return next
}
