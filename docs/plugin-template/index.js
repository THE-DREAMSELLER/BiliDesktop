/**
 * 插件入口文件。
 *
 * 执行环境：渲染进程（和主程序同一个 JS 环境，但拿不到 Node 能力）。
 * 通过全局的 `biliPlugin` 对象访问宿主能力。
 *
 * 注意：这个文件是通过 Blob URL + 动态 import 加载的，所以可以写
 * ES module 语法（import / export），但通常不需要 —— 直接用 biliPlugin
 * 就行。
 */
;(function () {
  var api = window.biliPlugin
  if (!api) {
    console.warn('[my-plugin] 没拿到 biliPlugin，插件可能未启用')
    return
  }

  api.log('插件启动，版本', api.getSetting('enabled'))

  /** 当前视频 */
  var video = null
  /** 已经处理过的视频，避免重复执行 */
  var lastKey = ''

  /** 视频切换时触发 */
  api.onVideoChange(function (v) {
    video = v
    if (!v) return

    var key = v.bvid + ':' + v.cid
    if (key === lastKey) return
    lastKey = key

    // 读取弹幕
    var danmaku = api.getDanmaku()
    api.log('新视频', v.title, '弹幕数', danmaku.length)

    // 这里写你的逻辑
    // 例如：找出所有含「名场面」的弹幕时间点
    var hits = danmaku.filter(function (d) {
      return d.text.indexOf('名场面') >= 0
    })
    if (hits.length > 0) {
      api.toast('发现 ' + hits.length + ' 个名场面')
    }
  })

  /** 播放进度更新（约每 250ms 一次） */
  api.onTimeUpdate(function (time, duration) {
    if (!video) return
    if (!api.getSetting('enabled')) return

    // 这里写你的逻辑
    // 例如：播放到 60 秒时提示一次
    if (time >= 60 && time < 60.5) {
      api.toast('已播放 1 分钟')
    }
  })
})()
