# 安全策略

## 支持范围

| 版本 | 是否维护 |
| --- | --- |
| 最新 release | ✅ |
| 旧版本 | ❌ 请先升级到最新版再报告 |

## 报告安全问题

如果你发现了安全漏洞，**请不要公开开 Issue**，改用以下方式私下联系：

- 通过 GitHub 的 [Security Advisories](../../security/advisories/new) 私密报告
- 或在 Issue 中仅说明「存在安全问题，请求私下沟通」

请在报告中包含：

1. 漏洞类型与影响范围
2. 复现步骤
3. 可能的修复建议

我们会在确认后尽快修复并在 release notes 中致谢（如你愿意署名）。

## 本项目如何处理敏感数据

| 数据 | 存储位置 | 是否外传 |
| --- | --- | --- |
| 登录 Cookie | Electron `session`（系统级加密）+ `userData` 目录 | ❌ 仅发往 bilibili.com |
| 应用设置 | `userData/settings.json` | ❌ |
| 搜索历史 | 渲染进程 `localStorage` | ❌ |
| 诊断日志 | `userData/diag.log`（2MB 轮转） | ❌ |
| 下载文件 | 用户指定目录 | ❌ |

**本项目不含任何遥测、埋点或数据上报代码。**

## 已知的安全边界

- 本项目调用的是 B 站 Web 端公开接口，依赖用户自己的登录态
- 不存储、不代理、不共享任何用户凭据
- 不包含 DRM 绕过、付费内容破解等能力
- 所有网络请求仅发往 `*.bilibili.com` / `*.bilivideo.com` 等 B 站官方域名

## 用户须知

⚠️ **切勿将 Cookie 分享给他人**。`SESSDATA` 等同于账号凭据，泄露后他人可完全控制你的账号。

如果怀疑 Cookie 泄露，请立即到 [B 站账号安全页](https://passport.bilibili.com/account/security) 退出所有设备并修改密码。
