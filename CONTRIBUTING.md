# 贡献指南

感谢你愿意为 BiliDesktop 做出贡献！

## 开始之前

1. 先搜索 [Issues](../../issues) 确认问题尚未被报告
2. 大型改动建议先开 Issue 讨论方案，避免白做工
3. 提交 PR 前请确保本地通过类型检查

## 开发环境

```bash
# 克隆
git clone https://github.com/THE-DREAMSELLER/BiliDesktop.git
cd BiliDesktop

# 安装依赖（必须用 pnpm）
pnpm install

# 启动开发模式
pnpm dev

# 类型检查（提交前必做）
pnpm typecheck
```

## 代码约定

### 注释

本项目重视注释，但要求写**「为什么」**而不是**「是什么」**：

```ts
// ❌ 无意义：重复代码本身
// 设置播放倍速
video.playbackRate = rate

// ✅ 有价值：解释非显然的原因
// 必须放在 v.load() 之后：load() 会重置媒体状态，
// 在它之前设置可能被丢弃
video.playbackRate = rate
```

涉及 B 站接口的改动，请在注释中注明：
- 接口路径
- 实测结论（尤其是与文档不符的行为）
- 踩过的坑

### 提交信息

使用清晰的祈使句描述改动：

```
fix: 修复切换画质后播放进度归零
feat: 右键菜单增加收藏与稍后再看
perf: 弹幕渲染改为游标扫描，降低高弹幕视频掉帧
docs: 补充画质权限说明
refactor: 拆分 Player 的巨型 effect
```

### 不要提交

- `node_modules/`、`out/`、`release/`（已在 `.gitignore`）
- **任何包含 Cookie、token、账号信息的文件**
- 本地调试脚本（`diag-*.js`、`verify-*.js`、`probe-*.js`）
- 与改动无关的格式化噪音

## 报告 Bug

请包含：

| 项 | 说明 |
| --- | --- |
| 环境 | 操作系统版本、软件版本号（设置页底部） |
| 复现步骤 | 尽量具体，能稳定复现 |
| 期望行为 | 你认为应该发生什么 |
| 实际行为 | 实际发生了什么 |
| 日志 | `userData/diag.log` 中的相关片段 |

## 提交 PR

1. Fork 本仓库
2. 从 `main` 创建分支：`git checkout -b fix/your-fix`
3. 提交改动（保持 commit 粒度合理）
4. 推送并创建 Pull Request
5. 在 PR 描述中说明：解决了什么问题、如何验证

## 代码审查标准

PR 会被重点检查：

- 是否通过 `pnpm typecheck`
- 关键逻辑是否有解释性注释
- 是否引入了新的性能问题（列表重渲染、未清理的定时器、主线程同步 IO）
- 错误处理是否完整（用户能否看到失败原因）
- 是否破坏现有功能

## 特别欢迎的贡献

- macOS / Linux 平台适配与验证
- 无障碍改进
- 性能优化（尤其是长列表与播放器）
- 文档完善
- 国际化
