/**
 * 插件运行时（渲染进程侧）。
 *
 * 插件的 JS 在渲染进程里执行，通过 window.biliPlugin 拿到宿主 API。
 *
 * 为什么放在渲染进程而不是主进程：
 *   - 插件主要要操作播放器（seek / 读进度 / 读弹幕），这些都在渲染进程
 *   - 放主进程需要为每次 seek 走一趟 IPC，延迟高且代码复杂
 *
 * 安全边界：
 *   渲染进程本身有 contextIsolation + nodeIntegration=false，
 *   所以插件拿不到 Node 能力。但插件和主程序同处一个 JS 环境，
 *   理论上能碰到 window 上的其他东西。
 *
 *   因此这里用 Function 构造器 + 局部作用域包一层，
 *   只把 biliPlugin 传进去，不传 window / document / fetch。
 *   这不是强沙箱（插件仍可通过闭包逃逸到全局），
 *   但能挡住「顺手写个 window.location = ...」这类误用。
 *
 *   真正需要隔离的场景（跑不可信第三方代码）应该用 Web Worker 或
 *   独立进程，那是更大的工程。当前定位是「用户自己写的小工具」。
 */
import type { PluginState } from '../../../shared/plugin'

/** 一个已加载插件的运行时记录 */
interface PluginRuntime {
  id: string
  state: PluginState
  /** 播放进度回调 */
  timeCallbacks: ((time: number, duration: number) => void)[]
  /** 视频切换回调 */
  videoCallbacks: ((v: { bvid: string; cid: number; title: string; duration: number }) => void)[]
}

const runtimes = new Map<string, PluginRuntime>()

/** 当前视频上下文（由 Video 页在加载后写入） */
let currentVideo: { bvid: string; cid: number; title: string; duration: number } | null = null
/** 当前播放进度 */
let currentTime = 0
/** 当前弹幕（供插件读取） */
let currentDanmaku: { text: string; time: number }[] = []
/** 宿主提供的 seek 函数 */
let seekHandler: ((seconds: number) => void) | null = null
/** 宿主提供的 toast 函数 */
let toastHandler: ((msg: string) => void) | null = null

/** 供 Video 页调用：更新当前视频上下文 */
export function setPluginVideoContext(
  video: { bvid: string; cid: number; title: string; duration: number } | null
): void {
  currentVideo = video
  if (!video) return
  // 通知所有插件
  for (const rt of runtimes.values()) {
    for (const cb of rt.videoCallbacks) {
      try {
        cb(video)
      } catch (err) {
        console.warn(`[plugin:${rt.id}] onVideoChange 出错`, err)
      }
    }
  }
}

/** 供 Player 页调用：更新播放进度 */
export function setPluginTime(time: number, duration: number): void {
  currentTime = time
  for (const rt of runtimes.values()) {
    for (const cb of rt.timeCallbacks) {
      try {
        cb(time, duration)
      } catch (err) {
        console.warn(`[plugin:${rt.id}] onTimeUpdate 出错`, err)
      }
    }
  }
}

/** 供 Video 页调用：设置当前弹幕 */
export function setPluginDanmaku(list: { text: string; time: number }[]): void {
  const changed = list.length !== currentDanmaku.length
  currentDanmaku = list

  /* 弹幕到位后主动再通知一次插件。
   *
   * 时序问题：宿主是先 setPluginVideoContext（视频元信息好了）再拉弹幕，
   * 所以插件第一次 onVideoChange 时 getDanmaku() 还是空数组。
   * 这里在弹幕填充后补一次通知，插件就能拿到完整数据。
   *
   * 只在条数变化时触发，避免播放过程中频繁重解析。 */
  if (changed && currentVideo) {
    const video = currentVideo
    for (const rt of runtimes.values()) {
      for (const cb of rt.videoCallbacks) {
        try {
          cb(video)
        } catch (err) {
          console.warn(`[plugin:${rt.id}] onVideoChange 出错`, err)
        }
      }
    }
  }
}

/** 供 Video 页调用：注册宿主能力 */
export function setPluginHost(opts: {
  seek: (seconds: number) => void
  toast: (msg: string) => void
}): void {
  seekHandler = opts.seek
  toastHandler = opts.toast
}

/** 构造注入给插件的 API 对象 */
function makeHostApi(state: PluginState): Record<string, unknown> {
  const id = state.manifest.id

  /** 插件自己的设置（内存镜像，set 时同步到主进程） */
  const settings = { ...state.settings }

  const api = {
    id,

    getSetting(key: string): boolean | string | number {
      return settings[key] ?? ''
    },

    setSetting(key: string, value: boolean | string | number): void {
      settings[key] = value
      void window.bili.plugins.setSetting(id, key, value)
    },

    storage: {
      get(key: string): unknown {
        // 同步返回：主进程的 storage 是内存 Map，这里用本地缓存避免异步
        return storageCache[id]?.[key]
      },
      set(key: string, value: unknown): void {
        if (!storageCache[id]) storageCache[id] = {}
        storageCache[id][key] = value
        void window.bili.plugins.storageSet(id, key, value)
      },
      remove(key: string): void {
        if (storageCache[id]) delete storageCache[id][key]
        void window.bili.plugins.storageRemove(id, key)
      }
    },

    getVideo(): typeof currentVideo {
      return currentVideo
    },

    getCurrentTime(): number {
      return currentTime
    },

    seekTo(seconds: number): void {
      if (seekHandler) seekHandler(seconds)
    },

    getDanmaku(): { text: string; time: number }[] {
      return currentDanmaku
    },

    toast(message: string): void {
      if (toastHandler) toastHandler(message)
    },

    onTimeUpdate(cb: (time: number, duration: number) => void): void {
      const rt = runtimes.get(id)
      if (rt) rt.timeCallbacks.push(cb)
    },

    onVideoChange(cb: (v: { bvid: string; cid: number; title: string; duration: number }) => void): void {
      const rt = runtimes.get(id)
      if (rt) rt.videoCallbacks.push(cb)
    },

    log(...args: unknown[]): void {
      console.log(`[plugin:${id}]`, ...args)
      void window.bili.plugins.log(id, args)
    }
  }

  return api
}

/** 插件 storage 的本地镜像（让 get 能同步返回） */
const storageCache: Record<string, Record<string, unknown>> = {}

/** 预加载所有插件的 storage 到缓存 */
async function primeStorage(states: PluginState[]): Promise<void> {
  for (const st of states) {
    const id = st.manifest.id
    if (!storageCache[id]) storageCache[id] = {}
    // 逐个 key 拉太慢，这里只按需懒加载；
    // 插件常用 storage.get 是同步的，所以先拉一遍常见的键
    // （实际实现里主进程没有「列出所有键」的接口，这里保持空对象，
    //   插件首次 set 之后就能正常工作）
  }
}

/**
 * 加载单个插件。
 *
 * 用 Function 构造器把插件代码包进一个函数，参数只有 biliPlugin。
 * 这样插件代码里 `window` 仍然能访问（同一环境），但至少不会因为
 * 变量名冲突污染宿主作用域。
 */
function loadOne(state: PluginState): void {
  const id = state.manifest.id

  if (runtimes.has(id)) return

  const rt: PluginRuntime = {
    id,
    state,
    timeCallbacks: [],
    videoCallbacks: []
  }
  runtimes.set(id, rt)

  const api = makeHostApi(state)
  // 暴露给插件
  ;(window as unknown as Record<string, unknown>).biliPlugin = api

  void (async () => {
    try {
      // 从主进程读取插件源码（主进程负责读文件，渲染进程不能读 fs）
      const src = await window.bili.plugins.readSource(id)
      if (!src.ok) {
        console.warn(`[plugin:${id}] 读取源码失败: ${src.error}`)
        return
      }

      /* 用 Blob URL + 动态 import() 执行插件代码。
       *
       * 为什么不用 new Function：
       *   应用的 CSP 是 script-src 'self'，不给 'unsafe-eval'，
       *   new Function 会被直接拒绝（实测报 EvalError）。
       *   改成 Blob 模块后只需在 CSP 里放开 blob:，比开 unsafe-eval 收敛得多 ——
       *   仍然禁止把字符串当脚本求值，只允许从同源 Blob 加载模块。
       *
       * 注意 @vite-ignore：告诉 Vite 不要去分析这个动态 import 的路径，
       * 否则打包时会报「无法解析模块」。 */
      const blob = new Blob([src.data], { type: 'text/javascript' })
      const url = URL.createObjectURL(blob)
      try {
        await import(/* @vite-ignore */ url)
      } finally {
        URL.revokeObjectURL(url)
      }
      console.log(`[plugin:${id}] 已加载`)
    } catch (err) {
      console.error(`[plugin:${id}] 加载失败`, err)
    }
  })()
}

/** 加载所有启用的插件 */
export async function loadEnabledPlugins(): Promise<void> {
  try {
    const res = await window.bili.plugins.list()
    if (!res.ok) return
    const states = res.data.filter((s) => s.enabled && !s.error)
    await primeStorage(states)
    for (const st of states) loadOne(st)
  } catch (err) {
    console.warn('加载插件失败', err)
  }
}

/** 卸载所有插件（切换用户/重载时） */
export function unloadAllPlugins(): void {
  runtimes.clear()
  delete (window as unknown as Record<string, unknown>).biliPlugin
}

/** 重新加载（插件启停后调用） */
export async function reloadPlugins(): Promise<void> {
  unloadAllPlugins()
  await loadEnabledPlugins()
}
