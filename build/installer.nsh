; ============================================================================
; BiliDesktop 安装程序外观定制
;
; 背景：electron-builder 默认的 NSIS 安装界面是标准 Windows 灰白配色，
; 和应用的粉色主题完全脱节。用户打开安装包第一眼看到的是灰色对话框，
; 会觉得「这不是同一个软件」。
;
; 定制手段（按侵入性从小到大）：
;   1. MUI_* 文字宏         —— 改标题、说明文字（低风险）
;   2. MUI_* 图片           —— 侧边栏/头部图（已在 package.json 配好）
;   3. MUI_BGCOLOR / 字体   —— 改背景色和字体（中风险，需验证不破版）
;   4. 自定义页面           —— 完全自绘（高风险，容易和升级流程冲突）
;
; 这里采用 1+2+3：视觉统一到粉色主题，但不改动安装流程本身。
; 理由：安装流程（权限提升、多用户、升级检测）是 electron-builder
; 精心处理过的，自己重写页面极易在「已安装旧版 → 升级」场景下出问题。
;
; 注意：本文件被注入到 electron-builder 生成的脚本中（已包含 MUI2），
; 所以只能定义尚未被 builder 定义的 MUI_* 宏。已被 builder 定义的
; （MUI_FINISHPAGE_RUN / MUI_ABORTWARNING 等）不可重复定义。
; ============================================================================

; ---------------------------------------------------------------- 关于配色
; MUI2 没有官方的背景色宏（MUI_BGCOLOR 不是标准宏，写了会编译失败）。
; NSIS 的对话框是系统原生控件，配色由 Windows 主题决定，脚本改不了。
; 所以视觉统一只能靠两张位图（installerSidebar / installerHeader）+
; 文字内容。这是 NSIS 方案的硬限制 —— 真要完全自绘，得换掉安装器
; （例如用 Electron 自己做一个），代价是失去 electron-builder 处理好的
; 权限提升、多用户、升级检测等逻辑。

; ---------------------------------------------------------------- 欢迎页
!define MUI_WELCOMEPAGE_TITLE "安装 BiliDesktop"
!define MUI_WELCOMEPAGE_TEXT "即将在这台电脑上安装 BiliDesktop —— 第三方哔哩哔哩桌面客户端。\r$\n$\r$\n安装完成后你将获得：\r$\n    · 个性化首页推荐、分区浏览、搜索（含直播分区）\r$\n    · 弹幕播放器（倍速 / 清晰度 / Hi-Res 无损音轨）\r$\n    · 直播、关注动态、消息中心\r$\n    · 插件系统，可自行扩展功能\r$\n$\r$\n点击「下一步」继续。"

; ---------------------------------------------------------------- 目录页
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择 BiliDesktop 的安装位置。$\r$\n建议安装到非系统盘（例如 E:\bilidesktop），方便整体备份或迁移。"
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "安装到"

; ---------------------------------------------------------------- 安装进度
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"

; ---------------------------------------------------------------- 完成页
!define MUI_FINISHPAGE_TITLE "BiliDesktop 安装完成"
!define MUI_FINISHPAGE_TEXT "BiliDesktop 已成功安装。$\r$\n$\r$\n所有用户数据（登录态、设置、缓存）都保存在程序目录下的 userdata 文件夹中，整个文件夹可以直接拷走。$\r$\n$\r$\n提示：在「设置 → 关于」里可以手动检查更新。"
!define MUI_FINISHPAGE_RUN_TEXT "立即运行 BiliDesktop"

; ---------------------------------------------------------------- 卸载页
!define MUI_UNWELCOMEPAGE_TITLE "卸载 BiliDesktop"
!define MUI_UNWELCOMEPAGE_TEXT "这将从你的电脑上移除 BiliDesktop。$\r$\n$\r$\n你的登录态、设置和观看记录保存在 userdata 文件夹中，默认不会被删除。$\r$\n$\r$\n点击「下一步」继续。"

!define MUI_UNCONFIRMPAGE_TEXT_TOP "即将卸载 BiliDesktop。"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "卸载位置"
