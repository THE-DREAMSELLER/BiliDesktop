; ============================================================================
; BiliDesktop 安装程序外观定制
;
; 背景：electron-builder 默认的 NSIS 界面是标准 Windows 灰白配色，
; 和应用的粉色主题脱节。用户打开安装包第一眼看到灰色对话框，
; 会觉得「这不是同一个软件」。
;
; ## 重要：electron-builder 的 assisted installer 没有欢迎页
;
; 页面顺序实际是：
;   安装选项（为哪位用户安装） → 安装目录 → 安装进度 → 完成
;
; 所以 `MUI_WELCOMEPAGE_*` 那组宏**完全不生效** —— 没有欢迎页可改。
; 想让安装包一打开就有品牌感，必须用 `customWelcomePage` 宏自己
; 插一页进去（见下方）。
;
; ## 定制手段（按侵入性从小到大）
;   1. MUI_* 文字宏      —— 改各页标题/说明（低风险，已用）
;   2. MUI_* 位图        —— 侧边栏/头部图（已在 package.json 配好）
;   3. customWelcomePage —— 自插欢迎页（中风险，纯展示页不影响安装流程）
;
; 不做的事：不改安装流程本身（权限提升、多用户、升级检测都是
; electron-builder 精心处理过的，自己重写极易在「已安装旧版 → 升级」
; 场景下出问题）。
;
; 注意：本文件被注入到 builder 生成的脚本中（已包含 MUI2），
; 只能定义尚未被 builder 定义的 MUI_* 宏。
; ============================================================================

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
!define MUI_UNCONFIRMPAGE_TEXT_TOP "即将卸载 BiliDesktop。$\r$\n$\r$\n你的登录态、设置和观看记录保存在 userdata 文件夹中，默认不会被删除。"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "卸载位置"

; ============================================================================
; 自定义欢迎页
;
; 这是安装包打开后用户看到的**第一屏**，也是最能体现品牌的地方。
; 用一个纯文字页（MUI_PAGE_WELCOME）承载，左侧会自动显示
; installerSidebar.bmp（粉色渐变 + Logo）。
;
; 为什么用标准 MUI_PAGE_WELCOME 而不是自绘窗口：
;   NSIS 自绘需要处理 DPI、焦点、键盘导航，且容易在
;   「静默安装 /S」时行为异常。标准欢迎页天然支持 /S 跳过，
;   风险低得多。
; ============================================================================
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装 BiliDesktop"
  !define MUI_WELCOMEPAGE_TEXT "第三方哔哩哔哩桌面客户端$\r$\n$\r$\n这是一个开源的第三方 B 站客户端，与哔哩哔哩官方无关。$\r$\n$\r$\n安装后你将获得：$\r$\n    · 个性化首页推荐、分区浏览、搜索（含直播分区）$\r$\n    · 弹幕播放器（倍速 / 清晰度 / Hi-Res 无损音轨）$\r$\n    · 直播、关注动态、消息中心$\r$\n    · 插件系统，可自行扩展功能$\r$\n$\r$\n点击「下一步」继续。"
  !insertmacro MUI_PAGE_WELCOME
!macroend
