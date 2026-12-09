# 待办任务（2026-12-09 暂停，明天继续）

## 当前版本状态

- **已发布**：v1.5.4（本地安装到 `E:\bilidesktop`，运行中）
- **git**：`19cb42e`，工作区干净，已推送到 `origin/main`
- **Release**：https://github.com/THE-DREAMSELLER/BiliDesktop/releases/tag/v1.5.4
- **下一个版本号**：**1.5.5**

---

## 一、已确认的结论（不要再重复排查）

### ffmpeg 打包问题 —— 已澄清，无问题

之前我误判「本地包没打包 ffmpeg」，**这是错的**，已实测更正：

- `resources/ffmpeg.exe`（61.5 MB）确实通过 `package.json` 的
  `extraResources` 打进了安装包
- 全新目录 `E:\bilitest` 静默安装后，`resources/ffmpeg.exe` 存在
- 实测下载一个视频：5 秒内 `status: done, progress: 100`，
  产出 4.45 MB MP4（文件头 `ftypisom` 正确），无 `.m4s` 残留
- **结论：用户下载本地 94 MB 安装包后，视频下载与 ffmpeg 合并功能完全正常**

**关于 94 MB vs CI 106 MB 的差异（尚未查明，但不影响功能）**：
- 本地 setup 98,614,388 bytes；CI 111,807,284 bytes；差 12.6 MB
- 两边都含 ffmpeg，差异原因未定位（可能是 NSIS 压缩级别/词典、
  或 CI runner 上 electron 依赖略有差异）
- 优先级低，功能无影响，除非用户再次追问

---

## 二、待处理问题（按优先级）

### 优先级 1：直播弹幕的两个新需求（用户 22:39 提出）

用户原话：「这个投喂一个浪漫城堡，点击前往直播间是什么弹幕？其次尝试接入
官方的表情系统，这样就能显示官方的表情包，而不是显示一个"[狗头]"等」

#### 1.1 「投喂1个浪漫城堡，点击前往TA的房间吧！」是什么弹幕

**已定位**：`src/main/bili/liveDanmu.ts` L235-241 的 `NOTICE_MSG` 分支

```ts
case 'NOTICE_MSG': {
  // 全区广播，通常是「xx 在直播间 yy 投喂了礼物」这类
  const d = j as Record<string, unknown>
  const text = String(d.msg_common ?? d.msg_self ?? '')
  if (!text) return null
  return { type: 'notice', uname: '', text: text.replace(/<[^>]+>/g, ''), ts }
}
```

- 这是 B 站的**全区广播（全站小电视/大航海礼物公告）**，
  协议命令 `NOTICE_MSG`，不是普通弹幕
- 当前实现直接塞进弹幕列表当普通文字显示，所以看起来像一条灰字弹幕
- **待改进**：
  - 应该单独归类为「系统公告」样式（比如带礼物图标、不同颜色）
  - 或者像 B 站网页版那样不混进弹幕流，单独展示
  - `NOTICE_MSG` 还有 `msg_type`、`business_id`、`name` 等字段可用来区分
    礼物公告/上舰公告/活动公告
  - 建议参考字段：`msg_type`（如 8=礼物）、`business_id`、
    `render_key`、`half`、`marquee` 等

#### 1.2 接入官方表情系统（[狗头] 等显示为图片）

**现状**：弹幕里的表情文本形如 `[狗头]`、`[大笑]`，目前原样显示成文字。

**B 站官方表情包接口**（需要实测确认）：

- 通用表情包列表：`https://api.bilibili.com/x/emote/user/panel/web?business=reply`
- 直播间表情包：`https://api.live.bilibili.com/xlive/web-ucenter/v2/emoticon/GetEmoticons?platform=pc&room_id=<id>`
- 每个表情有 `emoticon_unique` / `text` / `url` 字段
- 弹幕里文本 `[狗头]` 需要映射到对应 `url`

**实现思路**：
1. 主进程新增 `fetchEmoticons()`，缓存表情映射表（`text` → `url`）
2. 通过 IPC 暴露给渲染进程
3. `DanmakuEngine` 目前是纯 canvas 文本绘制，需要改成
   **支持图文混排**：
   - 解析弹幕文本，按 `[xxx]` 正则切分成文本段和表情段
   - 表情段用 `Image` 加载并 `drawImage` 到 canvas
   - 需要预加载图片、处理加载失败降级为文字
4. 侧栏弹幕列表（DOM 渲染）也要同步支持 `<img>`

**注意**：这是较大的改动，`danmaku.ts` 的绘制逻辑需要重构
（当前 `pushLive` / `spawn` / `tickLive` 都假设纯文本）。

---

### 优先级 2：用户之前提出的 4 个问题（尚未开始）

用户原话（更早一次提出）：

1. **视频详情页和刷视频，视频卡顿时视频中央的加载动画不会动**，
   只会停止在那不动然后加载，包括切分分区时出现的加载，
   只有静止的一个图标，不会动
   - **已定位可疑点**：`src/renderer/src/styles/global.css` L228-238
     有 `@media (prefers-reduced-motion: reduce)` 全局覆盖，
     把 `animation-duration` 设为 `0.01ms !important`
   - 需确认系统是否开启了「减少动画」，或另有原因（rAF 暂停）
   - 也可能是 `.spinner` 的 `animation` 在某个容器里被覆盖

2. **点开一个视频，视频卡了加载，会同时出现开始播放和加载图标，重叠在一起**
   - 播放器的「大播放按钮」和「loading spinner」同时可见
   - 需要改成互斥：loading 时不显示播放按钮

3. **稍后再看分区的播放列表排版和视频区域不搭配不合理**，
   也没有选择播放顺序的功能，稍后再看这个分区也不能进行
   选择按某种顺序排序（参考原版 B 站）
   - 需要重做「稍后再看」页面布局
   - 增加排序/播放顺序选择

4. **有的视频稿件被删除了或是被下架了，提示都是同一种，没有区分**
   - 需要区分「稿件不存在/已删除」vs「已下架/审核中/仅UP主可见」
   - B 站错误码不同，需要按错误码分别提示

---

## 三、工作流约定（用户长期要求）

每次修改完成后必须自动执行，不要问用户：

1. 更新版本号（`package.json` + `src/renderer/src/components/Layout.tsx`
   里的版本标签），注意 **package.json 必须无 BOM**（检查字节 `123,10,32`）
2. 更新 `CHANGELOG.md`
3. 关闭正在运行的 `BiliDesktop` / `electron` 进程
4. 构建：`electron-vite build` → `electron-builder --win`
5. 静默安装：`Start-Process release\BiliDesktop-X-setup.exe -ArgumentList "/S","/D=E:\bilidesktop" -Wait`
6. 启动已安装版本
7. 用 `present` 工具展示 setup + portable 两个 exe
8. 提交 + 推送 git
9. 创建 GitHub Release 并上传两个资产

### 构建环境路径（不在 PATH）

```
nodeDir = C:\Users\Admini\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin
node    = $nodeDir\node.exe
pnpm    = ...\dependencies\pnpm\bin\pnpm.cjs
```

构建命令：
```powershell
$env:PATH = "$nodeDir;$env:PATH"
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& node node_modules\electron-vite\bin\electron-vite.js build
& node node_modules\electron-builder\cli.js --win
```

### 重要陷阱

- `ELECTRON_RUN_AS_NODE=1` 会让 Electron 秒退 —— 启动前必须
  `Remove-Item Env:ELECTRON_RUN_AS_NODE`
- `package.json` 用 `pnpm` 编辑后可能带 BOM，必须用
  `New-Object System.Text.UTF8Encoding $false` 写回
- GitHub Release 上传资产若返回 **422** 表示同名资产已存在
- **GitHub Actions 会自动构建**：`.github/workflows/build.yml`
  在推送 `v*` tag 时自动打包并创建 Release（产物 106 MB，含 ffmpeg）。
  注意这会和手动创建的 Release 冲突 —— 考虑改为「只推 tag 让 Actions 构建」
- PowerShell 5.1 处理中文：`Invoke-RestMethod -Body <string>` 会乱码，
  要写 UTF-8 文件后按 byte array 发送

### 测试方法

- 已安装版本 CDP：`Start-Process "E:\bilidesktop\BiliDesktop.exe" --remote-debugging-port=9444`
- dev CDP：`electron-vite dev --remoteDebuggingPort 9333`
- 测试直播间：`5050`（人气高，弹幕多）、`24158116`
- 登录用户：「想吃芙露德莉丝大雷」，LV6，有大会员

---

## 四、临时文件清理状态

已清理：`lp*.js`、`lvfull.js`、`lvfs.js`、`shot-*.png`、`rel*.js`、
`an.js`、`pv153.js`、`pv154.js`、`dl*.js`、`verify-prod.js`

已清理临时目录：`E:\bilitest`、下载的测试 MP4

**工作区当前干净**（`git status` 无输出）
