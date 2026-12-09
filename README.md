# BiliDesktop · 第三方哔哩哔哩桌面客户端

[![License: MIT](https://img.shields.io/badge/License-MIT-fc8bab.svg)](LICENSE)
[![Electron](https://img.shields.io/badge/Electron-33-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white)](#)

基于 **Electron + React + TypeScript** 构建的 B 站桌面客户端，采用 B 站标志性粉色主题，支持深色/浅色/跟随系统三种主题模式。

> [!WARNING]
> 本项目**仅供学习与技术研究使用**，请遵守[哔哩哔哩用户协议](https://www.bilibili.com/blackboard/protocol.html)，不得用于商业用途或大规模抓取。所有内容版权归哔哩哔哩及原作者所有。

---

## 下载安装

前往 [**Releases**](../../releases/latest) 页面下载最新版本：

| 文件 | 说明 |
| --- | --- |
| `BiliDesktop-x.y.z-setup.exe` | 安装版，支持自动更新与开始菜单快捷方式 |
| `BiliDesktop-x.y.z-portable.exe` | 便携版，免安装，双击直接运行 |

> 当前仅提供 Windows x64 构建。安装包未做代码签名，首次运行时 Windows SmartScreen 可能提示「未知发布者」，选择「更多信息 → 仍要运行」即可。

---

## 目录

- [下载安装](#下载安装)
- [功能特性](#功能特性)
- [快速开始](#快速开始)
- [技术架构](#技术架构)
- [键盘快捷键](#键盘快捷键)
- [项目结构](#项目结构)
- [常见问题](#常见问题)
- [贡献指南](#贡献指南)
- [免责声明](#免责声明)
- [许可证](#许可证)

---

## 功能特性

### 内容浏览

| 模块 | 说明 |
| --- | --- |
| 🎬 首页推荐 | 无限滚动推荐流，支持「换一批」（每批内容完全不同），带推荐理由标签 |
| 🔥 热门排行 | 分页浏览热门视频 |
| 🗂️ 分区浏览 | 12 个一级分区 + 二级分区，重复点击当前分区可换一批 |
| 📱 刷视频 | 独立竖向视频流，↑↓ / 滚轮切换，支持上下滑动手势 |
| 🔍 搜索 | 视频 / UP 主双类型；视频支持综合、播放、最新、弹幕、收藏 5 种排序；**搜索历史 + 实时联想** |
| 📺 直播 | 分区浏览（12 个一级 + 400+ 二级分区）、推荐直播无限滚动、直播间播放与实时弹幕 |

### 播放器

| 功能 | 说明 |
| --- | --- |
| DASH 双流同步 | 音视频分离流手动同步，带分级 drift 校正（<0.25s 忽略 / ±3% 倍速追 / >0.8s 硬对齐） |
| 多清晰度 | 支持 8K / 4K / 1080P60 / 1080P+ / 1080P / 720P / 480P / 360P |
| 大会员画质标识 | 无权限的画质在菜单中标注「大会员」角标；被静默降级时给出说明 |
| Hi-Res 无损 | 部分视频提供 FLAC 无损音轨，可在控制栏切换 |
| 倍速 | 0.5x ~ 3x，支持记忆上次选择 |
| 音量记忆 | 记住音量与静音状态，跨视频保持 |
| 字幕 | 支持字幕轨选择与画面内渲染，AI 字幕带标识 |
| 弹幕 | Canvas 渲染引擎，支持滚动/顶部/底部弹幕、透明度、区域、字号、速度调节 |
| 进度条缩略图 | 悬停显示视频预览截图 |
| 自动连播 | 分P/合集播完自动下一集，带 3 秒倒计时可取消 |
| 断点续播 | 切换画质、切走再切回均保留播放进度 |
| 缓冲自愈 | 8 秒卡顿看门狗 + 备用 CDN 自动切换 |

### 互动

| 功能 | 说明 |
| --- | --- |
| 一键三连 | 点赞 + 投币 + 收藏 |
| 收藏夹 | 弹窗多选收藏夹、就地新建收藏夹 |
| 稍后再看 | 添加 / 移除 / 列表浏览，可「播放全部」组成连续播放单 |
| 评论区 | 热门/最新排序、楼中楼、评论点赞、发表评论、时间戳跳转 |
| 关注 / 动态 | UP 主页关注取关；关注流时间线支持视频、图文、转发、纯文字动态 |
| 私信 | 会话列表与消息收发 |

### 内容管理

- **右键菜单**：任意视频卡片右键即可「收藏到…」「稍后再看」「不感兴趣」「屏蔽此 UP 主」「屏蔽此分区」「按标签屏蔽」
- **黑名单体系**：分区、关键词/标签、UP 主、单个视频四类屏蔽，设置页统一管理
- **观看历史**：无限滚动，显示「看到 01:23」与续播入口

### 直播

| 功能 | 说明 |
| --- | --- |
| 分区浏览 | 12 个一级分区 + 各分区下的二级分区，点选即筛 |
| 推荐直播 | 进页面默认展示热门推荐，下拉自动加载更多 |
| 直播间播放 | HLS 拉流（原画），显示在线人数与画质 |
| 实时弹幕 | 接入 B 站 WebSocket 弹幕协议，支持普通弹幕 / 礼物 / 醒目留言 / 上舰 / 进场 / 点赞 / 公告 |
| 弹幕侧栏 | 按类型着色，渲染粉丝勋章、用户等级、SC 金额 |
| 连接自愈 | 多节点自动重试，连接状态可视化，断线自动重连 |

### 插件系统

应用支持导入第三方插件来扩展播放器行为。

| 功能 | 说明 |
| --- | --- |
| 插件目录 | `%APPDATA%/bili-desktop/plugins/<插件id>/`，启动时自动扫描 |
| 导入插件 | 设置 → 插件 → 导入插件，选文件夹即可 |
| 宿主 API | `getVideo` `getCurrentTime` `seekTo` `getDanmaku` `onVideoChange` `onTimeUpdate` `toast` `getSetting` `setSetting` `storage` |
| 可配置项 | 插件可在清单里声明 boolean / number / string / select 四类设置 |
| 内置插件 | **自动跳伞**：识别弹幕里的「空降 1:30」并自动跳转 |

插件开发文档见 [`docs/plugin-template/README.md`](docs/plugin-template/README.md)，
模板代码在同目录下，复制出来改 `plugin.json` 就能用。

> [!WARNING]
> 插件代码和主程序跑在同一个 JS 环境里，**不是沙箱**。虽然渲染进程有
> `contextIsolation` + `nodeIntegration: false`，插件拿不到 Node 能力，
> 但它能访问 `window` / `document` / `fetch`。**只安装你信任的插件。**

### 桌面集成

- 自绘标题栏（无边框窗口，最小化/最大化/关闭与标题栏同一层背景）
- 系统托盘：显示/隐藏、暂停/继续播放、退出
- 关闭行为可配置：每次询问 / 最小化到托盘 / 直接退出
- 窗口尺寸与位置记忆
- 全局主题：深色 / 浅色 / 跟随系统（监听系统变化实时切换）
- 单实例锁：重复启动时唤起已有窗口

---

## 快速开始

### 环境要求

- **Node.js** ≥ 18（推荐 20+）
- **pnpm** ≥ 8
- Windows 10/11（当前仅提供 Windows 构建）

### 克隆与安装

```bash
git clone https://github.com/THE-DREAMSELLER/BiliDesktop.git
cd BiliDesktop
pnpm install
```

> **关于 ffmpeg**：视频下载后的音视频合并依赖 `ffmpeg`。该二进制约 63MB，未纳入版本管理。请自行下载 [ffmpeg](https://ffmpeg.org/download.html) 后放到 `resources/ffmpeg.exe`，或将 `ffmpeg` 加入系统 `PATH`。未安装时下载功能仍可用，但会保留分离的音视频文件并给出提示。

### 开发模式

```bash
pnpm dev
```

启动后 Electron 窗口会自动打开，支持热更新。

> 如需调试，可加远程调试端口：
> ```bash
> pnpm dev -- --remoteDebuggingPort 9333
> ```
> 然后用 `chrome://inspect` 或 CDP 客户端连接 `http://127.0.0.1:9333/json`。

### 构建

```bash
# 仅编译（不打包）
pnpm build

# 打包为免安装目录
pnpm pack:win

# 打包为安装程序（NSIS）+ 便携版
pnpm dist:win
```

产物位于 `release/` 目录。

### 类型检查

```bash
pnpm typecheck
```

---

## 技术架构

```
┌─────────────────────────────────────────────────────────┐
│                     Electron 主进程                      │
│  ┌───────────────────────────────────────────────────┐  │
│  │  src/main/                                        │  │
│  │   ├── index.ts      窗口/托盘/生命周期             │  │
│  │   ├── ipc.ts        IPC handler 注册               │  │
│  │   ├── settings.ts   设置持久化（防抖写盘）          │  │
│  │   ├── download.ts   下载与 ffmpeg 合并             │  │
│  │   └── bili/         B 站 API 封装                  │  │
│  │        ├── http.ts      HTTP + Cookie + WBI 签名   │  │
│  │        ├── content.ts   推荐/分区/搜索/详情/播放源  │  │
│  │        ├── extras.ts    UP/动态/收藏/历史           │  │
│  │        ├── user.ts      登录/用户/稍后再看          │  │
│  │        ├── danmaku.ts   弹幕分段拉取 + protobuf 解析│  │
│  │        └── message.ts   私信                       │  │
│  └───────────────────────────────────────────────────┘  │
│                          ↕ contextBridge (IPC)           │
│  ┌───────────────────────────────────────────────────┐  │
│  │  src/preload/index.ts   暴露 window.bili           │  │
│  └───────────────────────────────────────────────────┘  │
│                          ↕                               │
│  ┌───────────────────────────────────────────────────┐  │
│  │  渲染进程 (React)                                  │  │
│  │   ├── pages/        17 个页面（路由级代码分割）      │  │
│  │   ├── components/   Player / VideoCard / SearchBox │  │
│  │   └── lib/          format / danmaku / blocklist   │  │
│  └───────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

### 关键实现说明

**为什么音视频要手动同步**
B 站 DASH 流把视频和音频拆成两个独立文件。本项目用 `<video>` + `<audio>` 双元素播放，需要持续校正时间偏差。校正策略分三档，避免频繁 seek 造成爆音。

**为什么进度保存在渲染阶段**
切换清晰度时 React 会先把新的 `<video src>` 提交到 DOM（触发 `emptied`，`currentTime` 归零），**之后**才执行 `useEffect`。如果进度保存写在 effect 里，读到的永远是 0。所以必须在 render 阶段（DOM 提交前）捕获进度。

**为什么弹幕用游标而不是全量扫描**
弹幕按时间排序，播放到第 60 分钟、有 1.6 万条弹幕时，每帧从下标 0 全量扫描会稳定掉帧。改为维护游标 + 二分重定位后，每帧只检查新增的几条。

**为什么设置写入要防抖**
设置页的滑块拖动会连续触发 `updateSettings`，每次都是一次 IPC + 一次磁盘写。主进程合并为 250ms 延迟落盘，退出前强制 flush。

---

## 键盘快捷键

播放器聚焦时可用（按 `?` 或 `/` 可随时查看帮助面板）：

| 快捷键 | 功能 |
| --- | --- |
| `空格` / `K` | 播放 / 暂停 |
| `←` / `→` | 快退 / 快进 5 秒 |
| 长按 `←` / `→` | 临时加速播放 |
| `↑` / `↓` | 音量 + / - |
| `M` | 静音切换 |
| `F` | 全屏切换 |
| `D` | 开关弹幕 |
| `?` / `/` | 显示快捷键帮助 |

刷视频页额外支持：

| 快捷键 | 功能 |
| --- | --- |
| `↑` / `↓` | 切换上/下一条视频 |
| `PageUp` / `PageDown` | 同上 |

---

## 项目结构

```
bili-desktop/
├── build/                    # 打包资源（图标、安装器素材）
├── resources/                # 运行时资源（ffmpeg.exe）
├── src/
│   ├── main/                 # Electron 主进程
│   │   └── bili/             # B 站 API 封装
│   ├── preload/              # 预加载脚本（contextBridge）
│   ├── renderer/             # React 渲染进程
│   │   └── src/
│   │       ├── pages/        # 页面组件
│   │       ├── components/   # 通用组件
│   │       ├── lib/          # 工具函数
│   │       └── styles/       # 全局样式与设计 token
│   └── shared/               # 主/渲染进程共享类型与常量
├── electron.vite.config.ts   # electron-vite 配置
├── package.json
└── tsconfig*.json
```

---

## 常见问题

**Q: 播放没有声音？**
A: 优先检查是否切换过 Hi-Res 音轨。部分视频的 FLAC 流在某些 CDN 节点不可用，切回普通音轨即可。项目已内置音频错误自动切换备用源的逻辑。

**Q: 某些画质选了之后没生效？**
A: 4K / 1080P60 / 杜比等属于大会员画质。无权限时 B 站会静默降级到有权限的最高画质，画质菜单里会显示「大会员」角标提示。

**Q: 登录后 Cookie 会保存在哪里？**
A: 保存在 Electron 的 `session`（系统级加密）和 `userData` 目录。**不会上传到任何服务器**。请勿将 Cookie 分享给他人，它等同于账号凭据。

**Q: 为什么打包体积接近 100MB？**
A: Electron 运行时本身约 80MB，加上 ffmpeg（用于下载后合并音视频）约 70MB（已压缩）。这是 Electron 应用的正常体积。

**Q: 支持 macOS / Linux 吗？**
A: 代码本身跨平台，但当前只验证并提供了 Windows 构建。欢迎社区补充其他平台。

---

## 贡献指南

欢迎提交 Issue 和 Pull Request。

### 开发约定

1. **提交前必须通过类型检查**
   ```bash
   pnpm typecheck
   ```

2. **代码风格**
   - 使用函数组件 + Hooks
   - 关键逻辑必须写注释说明「为什么」而不是「是什么」
   - 涉及 B 站接口的改动，请在注释中注明接口路径与实测结论

3. **不要提交的内容**
   - `node_modules/`、`out/`、`release/`
   - 任何包含 Cookie、token、个人账号信息的文件
   - 本地调试脚本

### 提交 Issue 时请包含

- 操作系统版本、软件版本号（设置页可见）
- 复现步骤
- 期望行为 vs 实际行为
- 相关截图或错误日志（`userData/diag.log`）

---

## 免责声明

1. 本项目为**非官方**第三方客户端，与哔哩哔哩官方无任何关联。
2. 所有视频、音频、弹幕、评论等内容版权归**哔哩哔哩及原作者**所有。
3. 本项目仅调用 B 站 Web 端公开接口，**不破解任何加密内容**，不绕过付费/权限限制。
4. 请勿将本项目用于商业用途、大规模抓取或任何违反用户协议的行为。
5. 使用本项目产生的任何后果由使用者自行承担。

如官方认为本项目侵犯权益，请联系删除。

---

## 许可证

[MIT License](LICENSE)

---

## 致谢

- [Electron](https://www.electronjs.org/) · [React](https://react.dev/) · [TypeScript](https://www.typescriptlang.org/)
- [electron-vite](https://electron-vite.org/) · [electron-builder](https://www.electron.build/)
- [ffmpeg](https://ffmpeg.org/)
- [bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect) 社区文档（已归档）
