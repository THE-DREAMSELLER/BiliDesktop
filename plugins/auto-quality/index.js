/**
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
