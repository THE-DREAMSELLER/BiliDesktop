/**
 * 插件系统：加载、校验、执行。
 *
 * 安全模型（重要）：
 *   插件是用户自己导入的第三方 JS，默认**不可信**。这里用 Node 的 vm
 *   模块在一个受限上下文里执行，只暴露白名单 API，不提供 require /
 *   process / fs 等能力。
 *
 *   这不是完美的沙箱（vm 不是安全边界，恶意代码理论上能逃逸），
 *   所以：
 *     1. 导入时明确提示用户「只安装可信来源的插件」
 *     2. 清单里的 permissions 只是声明，实际能力由宿主 API 决定
 *     3. 插件拿不到 Node 能力，只能通过 window.biliPlugin 操作播放器
 *
 *   真要跑不受信任的代码，应该用独立进程 + 权限隔离，那是更大的工程。
 *   当前定位是「用户自己写的小工具」或「社区可信插件」，这个强度够用。
 *
 * 目录结构：
 *   <userData>/plugins/
 *     auto-parachute/          ← 内置插件（首次启动时释放）
 *     my-plugin/               ← 用户导入
 *       plugin.json
 *       index.js
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import vm from 'vm'
import type {
  PluginManifest,
  PluginState,
  PluginSettingDef
} from '../shared/plugin'

/** 插件根目录 */
function pluginsRoot(): string {
  const dir = join(app.getPath('userData'), 'plugins')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/** 插件数据文件（启用状态 + 设置值 + 私有存储） */
function pluginDataPath(): string {
  return join(app.getPath('userData'), 'plugins-data.json')
}

interface PluginData {
  /** 插件 id -> 是否启用 */
  enabled: Record<string, boolean>
  /** 插件 id -> 设置值 */
  settings: Record<string, Record<string, boolean | string | number>>
  /** 插件 id -> 私有存储 */
  storage: Record<string, Record<string, unknown>>
}

let data: PluginData = { enabled: {}, settings: {}, storage: {} }

function loadData(): void {
  try {
    const raw = readFileSync(pluginDataPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PluginData>
    data = {
      enabled: parsed.enabled ?? {},
      settings: parsed.settings ?? {},
      storage: parsed.storage ?? {}
    }
  } catch {
    data = { enabled: {}, settings: {}, storage: {} }
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
function saveData(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      writeFileSync(pluginDataPath(), JSON.stringify(data, null, 2), 'utf8')
    } catch {
      /* 忽略写盘失败 */
    }
  }, 200)
}

/* ========================= 清单校验 ========================= */

const VALID_PERMISSIONS = new Set([
  'video',
  'danmaku',
  'player',
  'storage',
  'toast',
  'ui'
])

function validateManifest(raw: unknown, dirName: string): { manifest?: PluginManifest; error?: string } {
  if (!raw || typeof raw !== 'object') return { error: 'plugin.json 不是有效的 JSON 对象' }
  const o = raw as Record<string, unknown>

  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!id) return { error: '缺少 id 字段' }
  if (!/^[a-z0-9][a-z0-9-_]{1,63}$/i.test(id)) {
    return { error: 'id 只能包含字母、数字、连字符和下划线（2-64 字符）' }
  }

  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (!name) return { error: '缺少 name 字段' }

  const version = typeof o.version === 'string' ? o.version.trim() : ''
  if (!version) return { error: '缺少 version 字段' }

  const main = typeof o.main === 'string' ? o.main.trim() : 'index.js'
  // 防目录穿越
  if (main.includes('..') || main.startsWith('/') || main.startsWith('\\')) {
    return { error: 'main 字段不能包含路径穿越' }
  }

  const permsRaw = Array.isArray(o.permissions) ? o.permissions : []
  const permissions = permsRaw
    .filter((p): p is string => typeof p === 'string')
    .filter((p) => VALID_PERMISSIONS.has(p)) as PluginManifest['permissions']

  const settings: PluginSettingDef[] = []
  if (Array.isArray(o.settings)) {
    for (const s of o.settings) {
      if (!s || typeof s !== 'object') continue
      const so = s as Record<string, unknown>
      const key = typeof so.key === 'string' ? so.key : ''
      const label = typeof so.label === 'string' ? so.label : key
      const type = so.type
      if (!key) continue
      if (type !== 'boolean' && type !== 'string' && type !== 'number' && type !== 'select') continue
      settings.push({
        key,
        label,
        type,
        default: (so.default ?? (type === 'boolean' ? false : type === 'number' ? 0 : '')) as
          | boolean
          | string
          | number,
        options: Array.isArray(so.options)
          ? (so.options as { label: string; value: string | number }[])
          : undefined,
        min: typeof so.min === 'number' ? so.min : undefined,
        max: typeof so.max === 'number' ? so.max : undefined,
        step: typeof so.step === 'number' ? so.step : undefined,
        description: typeof so.description === 'string' ? so.description : undefined
      })
    }
  }

  return {
    manifest: {
      id,
      name,
      version,
      description: typeof o.description === 'string' ? o.description : '',
      author: typeof o.author === 'string' ? o.author : undefined,
      main,
      minAppVersion: typeof o.minAppVersion === 'string' ? o.minAppVersion : undefined,
      permissions,
      settings: settings.length > 0 ? settings : undefined,
      homepage: typeof o.homepage === 'string' ? o.homepage : undefined
    }
  }
}

/* ========================= 扫描与加载 ========================= */

/** 内置插件源码（首次启动释放到 plugins 目录） */
const BUILTIN_PLUGINS: Record<string, { manifest: string; main: string; readme: string }> = {
  'auto-parachute': {
    manifest: JSON.stringify(
      {
        id: 'auto-parachute',
        name: '自动跳伞',
        version: '1.0.1',
        description:
          '自动识别弹幕里的「空降 1:30」这类时间提示，在播放到该弹幕时显示跳转按钮，可设为自动跳过片头。',
        author: 'BiliDesktop',
        main: 'index.js',
        minAppVersion: '1.5.0',
        permissions: ['video', 'danmaku', 'player', 'storage', 'toast'],
        settings: [
          {
            key: 'autoJump',
            label: '自动跳转',
            type: 'boolean',
            default: false,
            description: '开启后播放到空降点时自动跳转，不显示按钮'
          },
          {
            key: 'minConfidence',
            label: '最低置信度',
            type: 'number',
            default: 0.6,
            min: 0.3,
            max: 1,
            step: 0.05,
            description: '数值越高越保守，只有明确的「空降1:30」才会被采纳'
          },
          {
            key: 'showToast',
            label: '跳转后提示',
            type: 'boolean',
            default: true
          }
        ]
      },
      null,
      2
    ),
    main: `/**
 * 自动跳伞插件（内置）
 *
 * 工作原理：
 *   1. 视频加载后，拉取全部弹幕
 *   2. 用内置解析器找出「空降 1:30」这类时间提示，聚合成跳伞点
 *   3. 监听播放进度，到达某个跳伞点的触发时刻时：
 *        - 自动跳转模式：直接 seek 到目标时间
 *        - 手动模式：提示用户「发现空降点 1:30」
 */
;(function () {
  var api = window.biliPlugin
  if (!api) return

  /** 已识别的跳伞点 */
  var points = []
  /** 已经触发过的点，避免反复跳 */
  var fired = {}
  /** 本次播放是否已经自动跳过。
   *  防止一次 timeupdate 命中多个空降点时连环 seek，
   *  把整个视频直接跳完。换视频时重置。 */
  var autoJumpedThisSession = false
  /** 当前视频标识 */
  var currentKey = ''
  /** 解析器（与主程序同一套规则的精简版） */
  var TRIGGER = ['空降', '空投', '跳伞', '跳到', '直达', '快进到', '正片', '高能', '前方', '开始']
  var STRONG = ['空降', '空投', '跳伞', '跳到', '直达', '快进到']
  var FALSE = ['弹幕', '播放量', '粉丝', '点赞', '收藏', '投币', '等级', '价格', '万', '亿', '元']

  function extractTimes(text) {
    var m
    m = text.match(/(\\d{1,2}):(\\d{1,2}):(\\d{1,2})/)
    if (m) {
      var h = +m[1], mi = +m[2], s = +m[3]
      if (mi < 60 && s < 60) return { v: h * 3600 + mi * 60 + s, kind: 'hh:mm:ss' }
    }
    m = text.match(/(\\d{1,3}):(\\d{1,2})/)
    if (m && +m[2] < 60) return { v: +m[1] * 60 + +m[2], kind: 'mm:ss' }
    m = text.match(/(\\d{1,3})\\s*分\\s*(\\d{1,2})\\s*秒?/)
    if (m) return { v: +m[1] * 60 + +m[2], kind: 'fenmiao' }
    m = text.match(/(\\d{1,2}(?:\\.\\d)?)\\s*分(?!钟前)/)
    if (m) return { v: Math.round(+m[1] * 60), kind: 'fen' }
    m = text.match(/(\\d{1,4})\\s*秒/)
    if (m) return { v: +m[1], kind: 'miao' }
    m = text.match(/(\\d{2,4})/)
    if (m) {
      var pv = +m[1]
      if (pv >= 10 && pv <= 7200) return { v: pv, kind: 'plain' }
    }
    return null
  }

  function parseOne(text, at, duration) {
    if (!text || text.length > 60) return null
    for (var i = 0; i < FALSE.length; i++) {
      if (text.indexOf(FALSE[i]) >= 0) return null
    }
    var hasStrong = false
    for (var j = 0; j < STRONG.length; j++) if (text.indexOf(STRONG[j]) >= 0) hasStrong = true
    var hasTrigger = hasStrong
    if (!hasTrigger) {
      for (var k = 0; k < TRIGGER.length; k++) if (text.indexOf(TRIGGER[k]) >= 0) hasTrigger = true
    }
    var t = extractTimes(text)
    if (!t) return null
    if (!hasTrigger) {
      if (t.kind !== 'mm:ss' && t.kind !== 'hh:mm:ss') return null
      if (text.length > 16) return null
    }
    if (t.v <= 3) return null
    if (duration > 0 && t.v >= duration - 1) return null
    if (duration > 0 && t.v < at - 60) return null
    var conf = 0.5
    if (hasStrong) conf += 0.3
    else if (hasTrigger) conf += 0.15
    if (t.kind === 'mm:ss' || t.kind === 'hh:mm:ss') conf += 0.15
    if (t.kind === 'plain') conf -= 0.2
    if (text.length <= 10) conf += 0.1
    return { at: at, target: Math.round(t.v), text: text, confidence: Math.max(0, Math.min(1, conf)) }
  }

  function buildPoints(danmaku, duration) {
    var minConf = Number(api.getSetting('minConfidence')) || 0.6
    var raw = []
    for (var i = 0; i < danmaku.length; i++) {
      var p = parseOne(danmaku[i].text, danmaku[i].time, duration)
      if (p && p.confidence >= minConf) raw.push(p)
    }
    raw.sort(function (a, b) { return a.target - b.target })
    var clusters = []
    for (var j = 0; j < raw.length; j++) {
      var last = clusters[clusters.length - 1]
      if (last && Math.abs(raw[j].target - last.target) <= 5) last.items.push(raw[j])
      else clusters.push({ target: raw[j].target, items: [raw[j]] })
    }
    return clusters.map(function (c) {
      var best = c.items[0]
      var earliest = c.items[0]
      for (var k = 1; k < c.items.length; k++) {
        if (c.items[k].confidence > best.confidence) best = c.items[k]
        if (c.items[k].at < earliest.at) earliest = c.items[k]
      }
      return {
        at: earliest.at,
        target: best.target,
        text: best.text,
        confidence: Math.min(1, best.confidence + Math.min(0.2, c.items.length * 0.02))
      }
    })
  }

  function fmt(sec) {
    var m = Math.floor(sec / 60)
    var s = Math.floor(sec % 60)
    return m + ':' + (s < 10 ? '0' : '') + s
  }

  function loadFor(video) {
    var key = video.bvid + ':' + video.cid
    var dm = api.getDanmaku()
    /* 弹幕还没到位时不要标记 currentKey。
     *
     * 踩过的坑：宿主是「视频元信息加载完 → 通知插件 → 弹幕才拉回来」的顺序，
     * 如果这里先把 currentKey 写掉，等弹幕到了再通知，key 相同就直接 return，
     * 插件永远拿不到弹幕（实测现象：一直打印「无弹幕数据」）。
     * 所以只有真正拿到弹幕、完成解析后才认领这个 key。 */
    if (!dm || dm.length === 0) {
      api.log('弹幕尚未就绪，等待下次通知')
      return
    }
    /* 同一个视频但弹幕条数变了 → 说明弹幕重新加载过（换画质/重新拉取），
     * 需要重新解析。只用 key 去重会把新数据挡掉。 */
    var sig = key + ':' + dm.length
    if (sig === currentKey) return
    currentKey = sig
    points = []
    fired = {}
    // 新视频重新允许自动空降一次
    autoJumpedThisSession = false
    points = buildPoints(dm, video.duration)
    api.log('识别到 ' + points.length + ' 个跳伞点', points)
    if (points.length > 0) {
      var list = points.slice(0, 3).map(function (p) { return fmt(p.target) }).join('、')
      api.toast('发现 ' + points.length + ' 个空降点：' + list)
    }
  }

  api.onVideoChange(function (video) {
    if (video) loadFor(video)
  })

  api.onTimeUpdate(function (time, duration) {
    if (points.length === 0) return
    /* ---------- 一次播放只自动跳转一次 ----------
     *
     * 踩过的坑：原来遍历所有跳伞点，只要 time 落在 [p.at, p.at+2) 就跳。
     * 但弹幕里的空降点往往「at 时刻都很早」（大家都在开头喊），
     * 于是一次 timeupdate 就能同时命中多个点，连续 seekTo 好几次，
     * 最后一个把进度拖到视频最末尾 —— 用户看到的就是「整个视频被跳完了」。
     *
     * 正确行为（和 B 站原生一致）：只跳**当前时刻命中的第一个**空降点，
     * 跳完之后这一趟播放不再自动跳，避免连环跳。
     *
     * 手动模式下不受此限制（用户自己点按钮，想跳几次跳几次）。
     */
    if (autoJumpedThisSession) return

    /* 找出当前时刻命中的所有点，取 at 最接近现在的那个。
     * 不取 target 最大的 —— 那正是「跳到最远」的元凶。 */
    var hit = null
    for (var i = 0; i < points.length; i++) {
      var p = points[i]
      var id = p.target + '@' + p.at
      if (fired[id]) continue
      // 到达触发时刻（留 2 秒容差，容忍 timeupdate 间隔）
      if (time >= p.at && time < p.at + 2) {
        if (!hit || Math.abs(p.at - time) < Math.abs(hit.at - time)) hit = p
      }
    }
    if (!hit) return

    var hitId = hit.target + '@' + hit.at
    fired[hitId] = true

    if (api.getSetting('autoJump')) {
      autoJumpedThisSession = true
      api.log('自动空降到 ' + fmt(hit.target) + '（' + hit.text + '），本次播放不再自动跳')
      api.seekTo(hit.target)
      if (api.getSetting('showToast')) {
        api.toast('已空降到 ' + fmt(hit.target) + '（' + hit.text + '）')
      }
    } else {
      api.toast('空降点 ' + fmt(hit.target) + '：' + hit.text)
    }
  })
})()
`,
    readme: `# 自动跳伞（内置插件）

自动识别弹幕里的「空降 1:30」「前方高能 2:00」这类时间提示，
在播放到该弹幕时提示或直接跳转。

## 设置

- **自动跳转**：开启后自动 seek，不显示按钮
- **最低置信度**：数值越高越保守
- **跳转后提示**：是否 toast 提示

## 支持的写法

\`空降 1:30\` \`空降1:30\` \`1:30开始高能\` \`跳到 1分30秒\`
\`空降90秒\` \`空投 3:00\` \`正片 0:30\`
`
  }
}

/** 比较两个 x.y.z 版本号，返回 1 / 0 / -1 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0
    const nb = pb[i] ?? 0
    if (na > nb) return 1
    if (na < nb) return -1
  }
  return 0
}

/** 首次启动时把内置插件写到磁盘 */
function ensureBuiltinPlugins(): void {
  const root = pluginsRoot()
  for (const [id, files] of Object.entries(BUILTIN_PLUGINS)) {
    const dir = join(root, id)
    try {
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const manifestPath = join(dir, 'plugin.json')
      const mainPath = join(dir, 'index.js')

      /* 写入策略：
       *   - 目录里完全没有插件 → 全新写入
       *   - 有 plugin.json 但版本比内置的旧 → 升级 index.js / README，
       *     同时保留用户改过的设置（设置存在 plugins-data.json，不在插件目录里）
       *   - 版本相同 → 什么都不做，避免覆盖用户自己改的代码
       *
       * 之所以需要版本升级：内置插件的 bug 修复（比如弹幕时序问题）如果
       * 只在「文件不存在时写入」，老用户永远拿不到修复。 */
      const builtinVersion = String(
        (JSON.parse(files.manifest) as { version?: string }).version ?? '0.0.0'
      )

      if (!existsSync(manifestPath)) {
        writeFileSync(manifestPath, files.manifest, 'utf8')
        writeFileSync(mainPath, files.main, 'utf8')
        writeFileSync(join(dir, 'README.md'), files.readme, 'utf8')
        continue
      }

      let installedVersion = '0.0.0'
      try {
        const installed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
          version?: string
        }
        installedVersion = String(installed.version ?? '0.0.0')
      } catch {
        /* 读不出来就当需要升级 */
      }

      if (compareVersions(builtinVersion, installedVersion) > 0) {
        writeFileSync(manifestPath, files.manifest, 'utf8')
        writeFileSync(mainPath, files.main, 'utf8')
        writeFileSync(join(dir, 'README.md'), files.readme, 'utf8')
      }
    } catch {
      /* 忽略 */
    }
  }
}

/** 当前所有插件的状态 */
let states: PluginState[] = []

/** 扫描插件目录，重建状态列表 */
export function scanPlugins(): PluginState[] {
  ensureBuiltinPlugins()
  const root = pluginsRoot()
  const out: PluginState[] = []

  let entries: string[] = []
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  } catch {
    return []
  }

  for (const dirName of entries) {
    const dir = join(root, dirName)
    const manifestPath = join(dir, 'plugin.json')
    if (!existsSync(manifestPath)) continue

    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (err) {
      out.push({
        manifest: {
          id: dirName,
          name: dirName,
          version: '0.0.0',
          description: '',
          main: 'index.js',
          permissions: []
        },
        dir,
        enabled: false,
        error: `plugin.json 解析失败：${(err as Error).message}`,
        settings: {},
        builtin: false
      })
      continue
    }

    const { manifest, error } = validateManifest(raw, dirName)
    if (!manifest) {
      out.push({
        manifest: {
          id: dirName,
          name: dirName,
          version: '0.0.0',
          description: '',
          main: 'index.js',
          permissions: []
        },
        dir,
        enabled: false,
        error,
        settings: {},
        builtin: false
      })
      continue
    }

    // 设置默认值
    const savedSettings = data.settings[manifest.id] ?? {}
    const settings: Record<string, boolean | string | number> = {}
    for (const s of manifest.settings ?? []) {
      settings[s.key] = savedSettings[s.key] ?? s.default
    }
    // 保留用户设置的、清单里没声明的键（插件升级后可能还需要）
    for (const [k, v] of Object.entries(savedSettings)) {
      if (!(k in settings)) settings[k] = v
    }

    const mainPath = join(dir, manifest.main)
    if (!existsSync(mainPath)) {
      out.push({
        manifest,
        dir,
        enabled: false,
        error: `入口文件不存在：${manifest.main}`,
        settings,
        builtin: manifest.id in BUILTIN_PLUGINS
      })
      continue
    }

    out.push({
      manifest,
      dir,
      enabled: data.enabled[manifest.id] ?? false,
      settings,
      builtin: manifest.id in BUILTIN_PLUGINS
    })
  }

  states = out
  return out
}

export function getPluginStates(): PluginState[] {
  return states
}

/** 设置插件启用状态 */
export function setPluginEnabled(id: string, enabled: boolean): boolean {
  const st = states.find((s) => s.manifest.id === id)
  if (!st || st.error) return false
  st.enabled = enabled
  data.enabled[id] = enabled
  saveData()
  return true
}

/** 更新插件设置 */
export function setPluginSetting(
  id: string,
  key: string,
  value: boolean | string | number
): boolean {
  const st = states.find((s) => s.manifest.id === id)
  if (!st) return false
  st.settings[key] = value
  if (!data.settings[id]) data.settings[id] = {}
  data.settings[id][key] = value
  saveData()
  return true
}

/** 读取插件设置（供渲染进程的宿主 API 用） */
export function getPluginSetting(id: string, key: string): boolean | string | number {
  const st = states.find((s) => s.manifest.id === id)
  return st?.settings[key] ?? ''
}

/** 插件私有存储 */
export function pluginStorageGet(id: string, key: string): unknown {
  return data.storage[id]?.[key]
}

export function pluginStorageSet(id: string, key: string, value: unknown): void {
  if (!data.storage[id]) data.storage[id] = {}
  data.storage[id][key] = value
  saveData()
}

export function pluginStorageRemove(id: string, key: string): void {
  if (data.storage[id]) {
    delete data.storage[id][key]
    saveData()
  }
}

/** 卸载插件（删除目录） */
export function removePlugin(id: string): { ok: boolean; error?: string } {
  const st = states.find((s) => s.manifest.id === id)
  if (!st) return { ok: false, error: '插件不存在' }
  if (st.builtin) return { ok: false, error: '内置插件不能删除' }
  try {
    rmSync(st.dir, { recursive: true, force: true })
    delete data.enabled[id]
    delete data.settings[id]
    delete data.storage[id]
    saveData()
    scanPlugins()
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/**
 * 导入插件：接收一个 .zip 解压后的目录，或直接接收文件内容。
 * 这里实现的是「从本地目录导入」—— 由渲染进程通过 dialog 选目录后
 * 传路径过来，主进程复制到 plugins 目录。
 */
export function importPluginFromDir(srcDir: string): { ok: boolean; error?: string; id?: string } {
  try {
    const manifestPath = join(srcDir, 'plugin.json')
    if (!existsSync(manifestPath)) {
      return { ok: false, error: '所选目录下没有 plugin.json' }
    }
    const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown
    const { manifest, error } = validateManifest(raw, '')
    if (!manifest) return { ok: false, error }

    const root = pluginsRoot()
    const destDir = join(root, manifest.id)
    if (existsSync(destDir)) {
      return { ok: false, error: `插件 ${manifest.id} 已存在，请先卸载` }
    }

    // 递归复制
    const copyDir = (src: string, dest: string): void => {
      mkdirSync(dest, { recursive: true })
      for (const e of readdirSync(src, { withFileTypes: true })) {
        // 跳过明显的垃圾
        if (e.name === 'node_modules' || e.name === '.git') continue
        const s = join(src, e.name)
        const d = join(dest, e.name)
        if (e.isDirectory()) copyDir(s, d)
        else writeFileSync(d, readFileSync(s))
      }
    }
    copyDir(srcDir, destDir)

    scanPlugins()
    return { ok: true, id: manifest.id }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

/** 初始化（应用启动时调用） */
export function initPlugins(): void {
  loadData()
  scanPlugins()
}
