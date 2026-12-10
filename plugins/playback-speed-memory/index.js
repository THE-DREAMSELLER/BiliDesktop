/**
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
