/**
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
    m = text.match(/(\d{1,2}):(\d{1,2}):(\d{1,2})/)
    if (m) {
      var h = +m[1], mi = +m[2], s = +m[3]
      if (mi < 60 && s < 60) return { v: h * 3600 + mi * 60 + s, kind: 'hh:mm:ss' }
    }
    m = text.match(/(\d{1,3}):(\d{1,2})/)
    if (m && +m[2] < 60) return { v: +m[1] * 60 + +m[2], kind: 'mm:ss' }
    m = text.match(/(\d{1,3})\s*分\s*(\d{1,2})\s*秒?/)
    if (m) return { v: +m[1] * 60 + +m[2], kind: 'fenmiao' }
    m = text.match(/(\d{1,2}(?:\.\d)?)\s*分(?!钟前)/)
    if (m) return { v: Math.round(+m[1] * 60), kind: 'fen' }
    m = text.match(/(\d{1,4})\s*秒/)
    if (m) return { v: +m[1], kind: 'miao' }
    m = text.match(/(\d{2,4})/)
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
