/**
 * 插件清单格式。
 *
 * 一个插件是一个目录，至少包含 plugin.json 和入口 JS：
 *
 *   plugins/
 *     my-plugin/
 *       plugin.json     ← 清单
 *       index.js        ← 入口（由 main 字段指定）
 *       README.md       ← 可选说明
 *
 * plugin.json 示例：
 *   {
 *     "id": "auto-parachute",
 *     "name": "自动跳伞",
 *     "version": "1.0.0",
 *     "description": "自动识别空降弹幕并跳过片头",
 *     "author": "BiliDesktop",
 *     "main": "index.js",
 *     "minAppVersion": "1.5.0",
 *     "permissions": ["video", "danmaku", "storage"],
 *     "settings": [
 *       { "key": "autoJump", "label": "自动跳转", "type": "boolean", "default": true }
 *     ]
 *   }
 */

/** 插件权限 */
export type PluginPermission =
  /** 读取当前视频信息（标题/bvid/时长/分P） */
  | 'video'
  /** 读取弹幕列表 */
  | 'danmaku'
  /** 控制播放（跳转/播放/暂停） */
  | 'player'
  /** 读写插件自己的存储 */
  | 'storage'
  /** 显示提示消息 */
  | 'toast'
  /** 在播放器上叠加自定义 UI */
  | 'ui'

/** 插件设置项定义 */
export interface PluginSettingDef {
  key: string
  label: string
  type: 'boolean' | 'string' | 'number' | 'select'
  default: boolean | string | number
  /** type=select 时的选项 */
  options?: { label: string; value: string | number }[]
  /** type=number 时的范围 */
  min?: number
  max?: number
  step?: number
  description?: string
}

/** 插件清单 */
export interface PluginManifest {
  id: string
  name: string
  version: string
  description: string
  author?: string
  /** 入口文件，相对插件目录 */
  main: string
  /** 最低应用版本要求 */
  minAppVersion?: string
  permissions: PluginPermission[]
  settings?: PluginSettingDef[]
  /** 主页 / 仓库地址 */
  homepage?: string
}

/** 插件运行状态 */
export interface PluginState {
  manifest: PluginManifest
  /** 插件目录绝对路径 */
  dir: string
  enabled: boolean
  /** 加载失败时的错误信息 */
  error?: string
  /** 用户设置值 */
  settings: Record<string, boolean | string | number>
  /** 是否为内置插件（内置插件不可删除） */
  builtin: boolean
}

/** 主进程 → 渲染进程推送的插件事件 */
export interface PluginEvent {
  pluginId: string
  type: 'toast' | 'jump' | 'log'
  payload: unknown
}

/** 插件可用的宿主 API（注入到插件沙箱里的 window.biliPlugin） */
export interface PluginHostApi {
  /** 插件自己的 id */
  readonly id: string
  /** 读取设置 */
  getSetting: (key: string) => boolean | string | number
  /** 写入设置 */
  setSetting: (key: string, value: boolean | string | number) => void
  /** 插件私有存储 */
  storage: {
    get: (key: string) => unknown
    set: (key: string, value: unknown) => void
    remove: (key: string) => void
  }
  /** 当前视频信息 */
  getVideo: () => { bvid: string; cid: number; title: string; duration: number } | null
  /** 当前播放进度（秒） */
  getCurrentTime: () => number
  /** 跳转到指定时间 */
  seekTo: (seconds: number) => void
  /** 弹幕列表 */
  getDanmaku: () => { text: string; time: number }[]
  /** 显示提示 */
  toast: (message: string) => void
  /** 注册一个「播放进度变化」回调 */
  onTimeUpdate: (cb: (time: number, duration: number) => void) => void
  /** 注册一个「视频切换」回调 */
  onVideoChange: (cb: (video: { bvid: string; cid: number; title: string; duration: number }) => void) => void
  /** 日志（写到主进程日志文件） */
  log: (...args: unknown[]) => void
}

/* ============================================================
 * 插件市场
 * ============================================================ */

/** 市场里的一条插件信息 */
export interface MarketPlugin {
  id: string
  name: string
  version: string
  description: string
  author?: string
  /** 插件目录在仓库内的相对路径，默认 plugins/<id> */
  dir?: string
  permissions?: string[]
  tags?: string[]
  /** 仓库标识（owner/repo） */
  repo?: string
  installed?: boolean
  installedVersion?: string
}

/** 一个插件仓库 */
export interface MarketRepo {
  repo: string
  name: string
  description?: string
  builtin?: boolean
  /**
   * 国内镜像地址前缀。
   *
   * GitHub raw 在国内经常连不上（raw.githubusercontent.com 被墙得比较彻底），
   * 所以允许给仓库配镜像。命中镜像时，原本的
   *   https://raw.githubusercontent.com/<repo>/<branch>/<path>
   * 会被替换成
   *   <mirror>/<repo>/<branch>/<path>
   *
   * 留空表示只走官方源。
   */
  mirror?: string
}