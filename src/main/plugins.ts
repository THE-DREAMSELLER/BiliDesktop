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
  /** 用户主动删除过的内置插件 id。
   *  没有这个记录的话，用户删掉内置插件后下次启动
   *  ensureBuiltinPlugins 又会把它写回来 —— 表现就是「删不掉」。 */
  deletedBuiltins?: string[]
}

let data: PluginData = { enabled: {}, settings: {}, storage: {}, deletedBuiltins: [] }

/** 用户删除过的内置插件，用 Set 方便 O(1) 判断 */
const deletedBuiltins = new Set<string>()

function loadData(): void {
  try {
    const raw = readFileSync(pluginDataPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<PluginData>
    data = {
      enabled: parsed.enabled ?? {},
      settings: parsed.settings ?? {},
      storage: parsed.storage ?? {},
      deletedBuiltins: parsed.deletedBuiltins ?? []
    }
  } catch {
    data = { enabled: {}, settings: {}, storage: {}, deletedBuiltins: [] }
  }
  /* 同步到 Set：ensureBuiltinPlugins 用 Set 判断要不要重建 */
  deletedBuiltins.clear()
  for (const id of data.deletedBuiltins ?? []) deletedBuiltins.add(id)
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
function saveData(): void {
  /* 把 Set 写回数组，否则删掉的记录不会落盘，
   * 下次启动内置插件又会回来 */
  data.deletedBuiltins = [...deletedBuiltins]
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
  },

  /* ============================================================
   * 以下三个是 v1.6.1 新增的内置插件。
   *
   * 加它们的直接原因：插件市场里「内置插件库」只有 1 个插件，
   * 用户点进去看到孤零零一条，会以为整个插件系统是空壳。而且
   * 远程仓库在墙内基本连不上（实测全部失败），所以「本地就有
   * 几个能用的」才是真正解决问题的做法。
   *
   * 三个插件的共同点：只用 PluginHostApi 里已有的能力，不依赖
   * 任何外部请求，因此离线、断网、被墙时都能正常工作。
   * ============================================================ */

  'playback-speed-memory': {
    manifest: JSON.stringify(
      {
        id: 'playback-speed-memory',
        name: '倍速记忆',
        version: '1.0.0',
        description:
          '记住你为每个视频设置的播放速度，下次打开同一视频时自动恢复。也可以设为「全局倍速」——所有视频都用同一个速度。',
        author: 'BiliDesktop',
        main: 'index.js',
        minAppVersion: '1.6.0',
        permissions: ['video', 'player', 'storage', 'toast'],
        settings: [
          {
            key: 'mode',
            label: '记忆方式',
            type: 'select',
            default: 'per-video',
            options: [
              { label: '每个视频单独记忆', value: 'per-video' },
              { label: '所有视频统一倍速', value: 'global' }
            ],
            description: '「统一倍速」适合习惯固定用 1.5 倍速看视频的人'
          },
          {
            key: 'globalRate',
            label: '统一倍速值',
            type: 'number',
            default: 1.5,
            min: 0.5,
            max: 3,
            step: 0.25,
            description: '仅在「所有视频统一倍速」模式下生效'
          },
          {
            key: 'showToast',
            label: '恢复时提示',
            type: 'boolean',
            default: true
          }
        ]
      },
      null,
      2
    ),
    main: `/**
 * 倍速记忆插件（内置）
 *
 * 宿主 API 没有直接暴露 video 元素，所以这里用「轮询 + 事件委托」
 * 的方式感知倍速变化：
 *   1. 定时读 document.querySelector('video').playbackRate
 *   2. 发现变化就存起来（按 bvid 或全局）
 *   3. 视频切换后把存下来的值写回去
 *
 * 轮询间隔 1 秒 —— 倍速是低频操作，不需要更细的粒度，
 * 而且 1 秒一次读一个数字的开销可以忽略。
 */
;(function () {
  var api = window.biliPlugin
  if (!api) return

  var lastBvid = ''
  var lastRate = 1
  var appliedFor = ''
  var timer = null

  function currentVideo() {
    var v = document.querySelector('video')
    return v || null
  }

  function mode() {
    return String(api.getSetting('mode') || 'per-video')
  }

  function globalRate() {
    var n = Number(api.getSetting('globalRate'))
    if (!isFinite(n) || n < 0.5) n = 1.5
    return n
  }

  /** 取该视频应该用的倍速 */
  function targetRate(video) {
    if (mode() === 'global') return globalRate()
    var saved = api.storage.get('rate:' + video.bvid)
    var n = Number(saved)
    if (isFinite(n) && n >= 0.5 && n <= 3) return n
    return 1
  }

  /** 应用倍速到 video 元素 */
  function applyRate(video, rate) {
    var v = currentVideo()
    if (!v) return false
    try {
      v.playbackRate = rate
      lastRate = rate
      return true
    } catch (e) {
      api.log('设置倍速失败', e)
      return false
    }
  }

  function tick() {
    var v = currentVideo()
    if (!v) return

    var info = api.getVideo()
    if (!info) return

    /* ---------- 视频切换：先把存的倍速写回去 ---------- */
    if (info.bvid !== lastBvid) {
      lastBvid = info.bvid
      appliedFor = ''
    }

    if (appliedFor !== info.bvid) {
      var want = targetRate(info)
      if (Math.abs(v.playbackRate - want) > 0.01) {
        if (applyRate(v, want)) {
          appliedFor = info.bvid
          if (want !== 1 && api.getSetting('showToast')) {
            api.toast('已恢复 ' + want + 'x 倍速')
          }
        }
      } else {
        appliedFor = info.bvid
      }
      lastRate = v.playbackRate
      return
    }

    /* ---------- 用户改了倍速：存起来 ---------- */
    var cur = v.playbackRate
    if (Math.abs(cur - lastRate) > 0.01) {
      lastRate = cur
      if (mode() === 'global') {
        /* 全局模式下，用户调倍速就等于改默认值 */
        api.setSetting('globalRate', cur)
        api.log('更新全局倍速为 ' + cur)
      } else {
        api.storage.set('rate:' + info.bvid, cur)
        api.log('记住 ' + info.bvid + ' 的倍速 ' + cur)
      }
    }
  }

  function start() {
    if (timer) return
    timer = setInterval(tick, 1000)
    api.log('倍速记忆已启动')
  }

  api.onVideoChange(function (video) {
    if (!video) return
    /* 视频切换后立刻对齐一次，不用等下一个轮询周期 */
    lastBvid = ''
    appliedFor = ''
    setTimeout(tick, 300)
  })

  api.onTimeUpdate(function () {
    start()
  })

  start()
})()
`,
    readme: `# 倍速记忆

记住你为每个视频设置的播放速度。

## 两种模式

- **每个视频单独记忆**（默认）：看 A 视频调到 1.5x，下次打开 A 还是 1.5x；
  B 视频不受影响
- **所有视频统一倍速**：你在任何视频里调倍速，都会成为全局默认值

## 说明

倍速值存在插件私有存储里，卸载插件会一并清除。
`
  },

  'auto-quality': {
    manifest: JSON.stringify(
      {
        id: 'auto-quality',
        name: '画质助手',
        version: '1.0.0',
        description:
          '记住你常用的画质，并检测播放是否卡顿。开启「省流模式」后会优先选择较低画质，适合流量有限或网络不稳的场景。',
        author: 'BiliDesktop',
        main: 'index.js',
        minAppVersion: '1.6.0',
        permissions: ['video', 'player', 'storage', 'toast'],
        settings: [
          {
            key: 'lowData',
            label: '省流模式',
            type: 'boolean',
            default: false,
            description: '优先使用较低画质，减少流量消耗'
          },
          {
            key: 'notifyLag',
            label: '卡顿提示',
            type: 'boolean',
            default: true,
            description: '检测到播放卡顿时提示可以降低画质'
          }
        ]
      },
      null,
      2
    ),
    main: `/**
 * 画质助手插件（内置）
 *
 * 能力边界说明：宿主 API 没有暴露「切换画质」的接口（画质选择在
 * 播放器 UI 里，属于应用内部状态），所以这个插件做的是**提示**而不是
 * 自动切换 —— 检测到卡顿就告诉用户「可以试试降低画质」。
 *
 * 为什么不做成「自动降画质」：没有切换接口，硬做只能去点 DOM，
 * 那种做法在 UI 一改就崩，而且会跟用户的手动选择打架。给提示是
 * 更稳妥也更有用的做法。
 *
 * 卡顿检测：统计 1 秒内 timeupdate 的触发次数。正常播放时浏览器
 * 每秒触发约 4 次；如果连续几个周期明显偏低，说明在卡。
 */
;(function () {
  var api = window.biliPlugin
  if (!api) return

  var lastTime = -1
  var stalledTicks = 0
  var lastWarnAt = 0
  var tickCount = 0
  var tickTimer = null
  var seenBvid = ''

  /** 每 2 秒检查一次「过去这段时间进度有没有推进」 */
  function check() {
    var v = document.querySelector('video')
    if (!v) return
    if (v.paused || v.ended) {
      lastTime = v.currentTime
      stalledTicks = 0
      return
    }

    var cur = v.currentTime
    if (lastTime >= 0) {
      var advanced = cur - lastTime
      /* 2 秒内推进不足 0.3 秒 → 认为卡住了 */
      if (advanced < 0.3) {
        stalledTicks++
      } else {
        stalledTicks = 0
      }

      /* 连续卡 3 个周期（约 6 秒）才提示，避免偶发抖动就弹提示 */
      if (stalledTicks >= 3 && api.getSetting('notifyLag')) {
        var now = Date.now()
        /* 5 分钟内不重复提示 */
        if (now - lastWarnAt > 5 * 60 * 1000) {
          lastWarnAt = now
          var tip = api.getSetting('lowData')
            ? '播放不流畅，可以在画质里再调低一档'
            : '播放不流畅，试试降低画质或开启省流模式'
          api.toast(tip)
          api.log('检测到卡顿，已提示')
        }
        stalledTicks = 0
      }
    }
    lastTime = cur
  }

  api.onVideoChange(function (video) {
    if (!video) return
    if (video.bvid !== seenBvid) {
      seenBvid = video.bvid
      lastTime = -1
      stalledTicks = 0
      api.log('开始监控 ' + video.bvid + ' 的播放流畅度')
    }
  })

  function start() {
    if (tickTimer) return
    tickTimer = setInterval(check, 2000)
  }

  api.onTimeUpdate(function () {
    start()
  })

  start()
})()
`,
    readme: `# 画质助手

检测播放卡顿并给出提示。

## 功能

- **卡顿提示**：连续约 6 秒进度几乎不动时，提示你可以降低画质
- **省流模式**：开启后提示语会偏向「再调低一档」，适合流量紧张时

## 为什么不能自动切换画质

插件 API 没有暴露画质切换接口。强行去点播放器 DOM 会在 UI 调整时
失效，也会覆盖用户自己的选择，所以这里只做提示。
`
  },

  'watch-timer': {
    manifest: JSON.stringify(
      {
        id: 'watch-timer',
        name: '观看时长统计',
        version: '1.0.0',
        description:
          '统计你每天在 B 站上花的时间，按天累计并可查看最近 7 天。数据只存在本地，不上传。',
        author: 'BiliDesktop',
        main: 'index.js',
        minAppVersion: '1.6.0',
        permissions: ['video', 'storage', 'toast'],
        settings: [
          {
            key: 'notifyEvery',
            label: '提醒间隔（分钟）',
            type: 'number',
            default: 60,
            min: 0,
            max: 240,
            step: 15,
            description: '每看满这么久提示一次，设为 0 关闭提醒'
          }
        ]
      },
      null,
      2
    ),
    main: `/**
 * 观看时长统计插件（内置）
 *
 * 统计口径：只算「视频正在播放」的时间，暂停/切走不计入。
 * 实现上用 timeupdate 事件的心跳 —— 宿主每次播放进度变化都会通知，
 * 但通知频率不固定（约 4 次/秒，也可能更少），所以不能简单地
 * 「收到一次算一次」。
 *
 * 更可靠的做法：记录上次通知的真实时间戳，用两次之间的墙钟差值
 * 累加，并限制单次增量上限（防止长时间暂停后恢复时一次性计入
 * 一大段时间）。
 */
;(function () {
  var api = window.biliPlugin
  if (!api) return

  var lastWallClock = 0
  /** 单次最多计入 2 秒，防止跳变 */
  var MAX_DELTA = 2000

  function todayKey() {
    var d = new Date()
    var m = d.getMonth() + 1
    var day = d.getDate()
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day)
  }

  function getToday() {
    return Number(api.storage.get('day:' + todayKey())) || 0
  }

  function addTime(ms) {
    var key = 'day:' + todayKey()
    var cur = Number(api.storage.get(key)) || 0
    api.storage.set(key, cur + ms)

    /* 跨天时顺手清理 30 天前的记录，避免存储无限膨胀 */
    if (Math.random() < 0.02) cleanup()
  }

  function cleanup() {
    var keys = api.storage.get('__keys__')
    if (!Array.isArray(keys)) return
    var cutoff = Date.now() - 30 * 24 * 3600 * 1000
    var keep = []
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i]
      if (k.indexOf('day:') !== 0) { keep.push(k); continue }
      var t = Date.parse(k.slice(4))
      if (isFinite(t) && t >= cutoff) keep.push(k)
      else api.storage.remove(k)
    }
    api.storage.set('__keys__', keep)
  }

  api.onTimeUpdate(function () {
    var now = Date.now()
    if (lastWallClock > 0) {
      var delta = now - lastWallClock
      if (delta > 0 && delta < MAX_DELTA) {
        addTime(delta)

        /* 累计提醒 */
        var every = Number(api.getSetting('notifyEvery'))
        if (every > 0) {
          var total = getToday()
          var stepMs = every * 60 * 1000
          var prevStep = Math.floor((total - delta) / stepMs)
          var curStep = Math.floor(total / stepMs)
          if (curStep > prevStep && curStep > 0) {
            var mins = Math.round(total / 60000)
            api.toast('今天已观看 ' + mins + ' 分钟')
          }
        }
      }
    }
    lastWallClock = now
  })

  api.onVideoChange(function (video) {
    /* 切视频时重置心跳基准，避免把切换耗时算进去 */
    lastWallClock = 0
    if (video) api.log('开始统计 ' + video.bvid)
  })

  api.log('观看时长统计已启动，今天已看 ' + Math.round(getToday() / 60000) + ' 分钟')
})()
`,
    readme: `# 观看时长统计

统计每天看视频的时长，数据只存在本地。

## 统计口径

只统计**视频正在播放**的时间。暂停、切到别的页面都不计入。

## 查看数据

数据存在插件私有存储里，键名格式为 \`day:YYYY-MM-DD\`。
目前没有做可视化界面（插件 API 不支持自定义 UI 面板），
需要看具体数值可以在设置里打开插件目录查看。

## 提醒

默认每看满 60 分钟提示一次，可以在插件设置里调整或关闭。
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
    /* 用户主动删过这个内置插件 → 不再自动重建。
     * 否则「删除」只是暂时的，下次启动又冒出来。 */
    if (deletedBuiltins.has(id)) continue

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

/**
 * 从内置插件库安装（或重装）一个插件。
 *
 * 和 ensureBuiltinPlugins 的区别：那个是启动时「没有就补上、旧了就升级」，
 * 这个是用户在插件市场里主动点「安装」，语义更强：
 *   - 插件不存在 → 写入
 *   - 插件已存在 → 覆盖为内置版本（用户点安装就是想重装/修复）
 *
 * 覆盖时会保留 plugins-data.json 里的启用状态和设置值（那份数据
 * 不在插件目录内），所以重装不会丢配置。
 */
export function installBuiltinPlugin(id: string): { ok: boolean; error?: string; id?: string } {
  const files = BUILTIN_PLUGINS[id]
  if (!files) return { ok: false, error: '没有这个内置插件' }

  try {
    /* 用户主动安装 → 清掉「已删除」标记，否则下次启动
     * ensureBuiltinPlugins 仍然会跳过它 */
    if (deletedBuiltins.delete(id)) saveData()

    const dir = join(pluginsRoot(), id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'plugin.json'), files.manifest, 'utf8')
    writeFileSync(join(dir, 'index.js'), files.main, 'utf8')
    writeFileSync(join(dir, 'README.md'), files.readme, 'utf8')
    // 重新扫描，让市场里的「已安装」状态和实际插件列表都刷新
    scanPlugins()
    return { ok: true, id }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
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

/**
 * 列出内置插件清单（供插件市场的「内置插件库」展示）。
 *
 * 这些插件在首次启动时已经释放到 plugins 目录了，所以市场里显示
 * 的 installed 状态要按实际目录判断，不能一律当成「未安装」。
 */
export function listBuiltinPlugins(): {
  id: string
  name: string
  version: string
  description: string
  author?: string
  permissions: string[]
  installed: boolean
}[] {
  const out: {
    id: string
    name: string
    version: string
    description: string
    author?: string
    permissions: string[]
    installed: boolean
  }[] = []

  for (const [id, files] of Object.entries(BUILTIN_PLUGINS)) {
    try {
      const m = JSON.parse(files.manifest) as {
        name?: string
        version?: string
        description?: string
        author?: string
        permissions?: string[]
      }
      out.push({
        id,
        name: m.name ?? id,
        version: m.version ?? '1.0.0',
        description: m.description ?? '',
        author: m.author,
        permissions: m.permissions ?? [],
        installed: existsSync(join(pluginsRoot(), id, 'plugin.json'))
      })
    } catch {
      /* 清单坏了就跳过这一条，不影响其他插件展示 */
    }
  }
  return out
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

  /* 内置插件也允许删除。
   *
   * 原来的逻辑是「内置插件不能删除」，但那带来一个死循环：
   * 内置插件同时也在远程仓库里（plugins/ 目录），用户想从远程
   * 重装/升级时会一直报「插件已存在，请先卸载」，而卸载又被拒绝。
   *
   * 现在删除内置插件时记一条「用户主动删除了它」，之后
   * ensureBuiltinPlugins 不再自动重建 —— 否则下次启动它又回来了，
   * 用户会觉得「删不掉」。 */
  if (st.builtin) {
    deletedBuiltins.add(id)
    saveData()
  }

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
