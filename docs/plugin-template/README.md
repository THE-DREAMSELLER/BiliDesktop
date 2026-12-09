# 插件开发说明

这份文档面向想给 BiliDesktop 写插件的人。

## 目录结构

一个插件就是一个文件夹，放进 `%APPDATA%/bili-desktop/plugins/` 下即可：

```
plugins/
└── my-plugin/
    ├── plugin.json    ← 清单（必需）
    ├── index.js       ← 入口代码（必需）
    └── README.md      ← 说明（可选）
```

应用启动时会扫描这个目录。也可以在「设置 → 插件 → 导入插件」里
选一个文件夹导入。

## plugin.json

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "description": "一句话说明",
  "author": "你的名字",
  "main": "index.js",
  "minAppVersion": "1.5.0",
  "permissions": ["video", "danmaku", "player", "storage", "toast"],
  "settings": []
}
```

| 字段 | 必需 | 说明 |
| --- | --- | --- |
| `id` | 是 | 唯一标识，只用小写字母、数字、连字符 |
| `name` | 是 | 显示名 |
| `version` | 是 | 语义化版本 |
| `description` | 否 | 一句话说明 |
| `author` | 否 | 作者 |
| `main` | 是 | 入口文件名 |
| `minAppVersion` | 否 | 要求的最低应用版本 |
| `permissions` | 否 | 声明用到的能力（见下） |
| `settings` | 否 | 用户可配置项 |

### permissions

声明式，目前不强制拦截，但会显示在设置页让用户知道插件要什么。

| 值 | 含义 |
| --- | --- |
| `video` | 读视频信息 |
| `danmaku` | 读弹幕 |
| `player` | 控制播放（seek） |
| `storage` | 持久化数据 |
| `toast` | 弹提示 |

### settings

支持四种类型：

```json
[
  { "key": "autoJump", "label": "自动跳转", "type": "boolean", "default": true },
  { "key": "minConfidence", "label": "最低置信度", "type": "number",
    "default": 0.6, "min": 0, "max": 1, "step": 0.05 },
  { "key": "prefix", "label": "前缀", "type": "string", "default": "" },
  { "key": "mode", "label": "模式", "type": "select", "default": "auto",
    "options": [{ "value": "auto", "label": "自动" }] }
]
```

## index.js

插件代码在一个立即执行函数里，通过全局 `biliPlugin` 拿宿主 API：

```js
;(function () {
  var api = window.biliPlugin

  api.onVideoChange(function (video) {
    // video: { bvid, cid, title, duration }
  })

  api.onTimeUpdate(function (time, duration) {
    // time: 当前播放秒数
  })
})()
```

## 宿主 API

| 方法 | 说明 |
| --- | --- |
| `api.id` | 插件 id |
| `api.getVideo()` | 当前视频 `{ bvid, cid, title, duration }`，无视频时为 `null` |
| `api.getCurrentTime()` | 当前播放秒数 |
| `api.seekTo(seconds)` | 跳转到指定秒数 |
| `api.getDanmaku()` | 当前视频的全部弹幕 `[{ text, time }]` |
| `api.onVideoChange(cb)` | 视频切换时回调 |
| `api.onTimeUpdate(cb)` | 播放进度更新时回调 |
| `api.toast(message)` | 弹提示 |
| `api.getSetting(key)` | 读设置 |
| `api.setSetting(key, value)` | 写设置（自动持久化） |
| `api.storage.get(key)` | 读持久化数据 |
| `api.storage.set(key, value)` | 写持久化数据 |
| `api.storage.remove(key)` | 删持久化数据 |
| `api.log(...)` | 打日志（同时写入主进程日志） |

## 时序注意

宿主加载视频的顺序是：

1. 拿到视频元信息 → 触发 `onVideoChange`
2. 拉弹幕 → 触发第二次 `onVideoChange`

所以第一次 `onVideoChange` 里 `getDanmaku()` 很可能是空数组。
**不要**在这种情况下把「已处理」标记写死，否则第二次通知会被你的
去重逻辑挡掉，插件永远拿不到弹幕。正确做法：

```js
api.onVideoChange(function (video) {
  var danmaku = api.getDanmaku()
  if (danmaku.length === 0) return   // 等下一次通知
  // 这里才做去重和解析
})
```

## 安全说明

**插件代码和主程序跑在同一个 JS 环境里，不是沙箱。**

虽然渲染进程本身有 `contextIsolation` + `nodeIntegration: false`，
插件拿不到 Node 能力（不能读文件、不能起进程），但它能访问 `window`、
`document`、`fetch` 等浏览器 API，也能改页面内容。

所以：

- **只安装你信任的插件**
- 不要运行来路不明的插件代码
- 插件作者应该只做声明过的事情

需要真正隔离的话应该用 Web Worker 或独立进程，那是更大的工程。

## 调试

打开开发者工具（`Ctrl+Shift+I`）能在 Console 里看到
`[plugin:<id>]` 前缀的日志。设置页的插件面板里也有「重新加载」按钮，
改完代码点一下就能生效，不用重启应用。
