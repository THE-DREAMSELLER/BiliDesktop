/**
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
