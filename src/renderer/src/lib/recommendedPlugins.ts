/**
 * 推荐的插件仓库 / 资源清单。
 *
 * 这些都是社区公开项目，插件系统本身不内置任何第三方代码，
 * 只是给用户一个「去哪里找插件」的入口。
 *
 * 说明：
 *   - 我们无法审核第三方代码，导入前请自行确认来源可信
 *   - 部分项目是浏览器扩展 / 用户脚本，格式与本项目插件不同，
 *     需要改写为 plugin.json + index.js 才能用
 *   - 链接失效或项目停止维护时，这里可能不及时，仅供参考
 */

export interface RecommendedRepo {
  name: string
  /** 一句话说明 */
  desc: string
  url: string
  /** 类型：可直装的插件 / 需要改写的参考实现 / 通用工具 */
  kind: 'plugin' | 'reference' | 'tool'
  /** 是否与跳伞/空降相关 */
  parachute?: boolean
  note?: string
}

export const RECOMMENDED_REPOS: RecommendedRepo[] = [
  {
    name: 'BiliDesktop 插件模板',
    desc: '本项目的插件开发模板，含 plugin.json 与宿主 API 示例，从零写插件从这里开始',
    url: 'https://github.com/THE-DREAMSELLER/BiliDesktop/tree/main/docs/plugin-template',
    kind: 'tool',
    note: '官方模板'
  },
  {
    name: 'B站弹幕跳伞（用户脚本）',
    desc: '识别「空降2:30」等弹幕时间提示并显示跳转按钮的 Greasy Fork 脚本',
    url: 'https://greasyfork.org/zh-CN/scripts/590835',
    kind: 'reference',
    parachute: true,
    note: '浏览器用户脚本，解析思路可参考'
  },
  {
    name: 'bilibili-API-collect（社区文档）',
    desc: 'B 站接口的社区整理文档，含直播弹幕协议、WBI 签名等说明',
    url: 'https://github.com/SocialSisterYi/bilibili-API-collect',
    kind: 'tool',
    note: '原仓库已归档，可找镜像'
  },
  {
    name: 'blive-proto（Rust 直播协议库）',
    desc: 'B 站直播弹幕 WebSocket / Protobuf / 认证协议的完整实现，写直播相关插件时的协议参考',
    url: 'https://github.com/keuin/blive-proto',
    kind: 'reference',
    note: '协议实现参考'
  },
  {
    name: 'bilibili_dm_lib（Go 直播弹幕库）',
    desc: '支持 Brotli/Zlib 解压与 Cookie 鉴权的直播弹幕订阅库',
    url: 'https://github.com/MatchaCake/bilibili_dm_lib',
    kind: 'reference',
    note: '协议实现参考'
  }
]

/** 插件开发文档（内置，直接展示在设置页） */
export const PLUGIN_DEV_DOC = `# 插件开发

## 目录结构

把插件放到用户数据目录的 plugins/ 下（设置页有「打开插件目录」按钮）：

  plugins/
    my-plugin/
      plugin.json     清单（必需）
      index.js        入口（由 main 字段指定）
      README.md       可选说明

## plugin.json

{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "description": "插件说明",
  "author": "你的名字",
  "main": "index.js",
  "permissions": ["video", "danmaku", "player", "storage", "toast"],
  "settings": [
    { "key": "enabled2", "label": "开关", "type": "boolean", "default": true }
  ]
}

id 只能包含字母、数字、连字符和下划线。

## 入口文件

插件代码在渲染进程执行，通过全局 window.biliPlugin 访问宿主能力：

  ;(function () {
    var api = window.biliPlugin
    if (!api) return

    api.onVideoChange(function (video) {
      api.log('切换视频', video.bvid, video.title)
    })

    api.onTimeUpdate(function (time, duration) {
      if (time > 10 && time < 11) api.toast('播放到 10 秒了')
    })
  })()

## 可用 API

| API | 说明 |
| --- | --- |
| api.id | 插件 id |
| api.getSetting(key) | 读设置 |
| api.setSetting(key, v) | 写设置 |
| api.storage.get/set/remove | 插件私有存储 |
| api.getVideo() | 当前视频 { bvid, cid, title, duration } |
| api.getCurrentTime() | 当前播放进度（秒） |
| api.seekTo(sec) | 跳转 |
| api.getDanmaku() | 弹幕列表 [{ text, time }] |
| api.toast(msg) | 显示提示 |
| api.onTimeUpdate(cb) | 播放进度回调 |
| api.onVideoChange(cb) | 视频切换回调 |
| api.log(...) | 日志 |

## 注意

- 插件运行在主程序的 JS 环境里，**没有 Node 能力**（不能读写文件、不能发网络请求）
- 目前不是强沙箱，请只安装你信任的插件
- 插件出错不会影响主程序，错误会打到控制台
`
