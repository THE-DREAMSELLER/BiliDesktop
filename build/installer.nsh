;--------------------------------
; BiliDesktop 安装向导自定义文案
;
; 本文件被注入到 electron-builder 生成的脚本中（已包含 MUI2），
; 因此只能定义尚未被 builder 定义的 MUI_* 文案宏。
; 已被 builder 定义的（MUI_FINISHPAGE_RUN / MUI_ABORTWARNING 等）不可重复定义。
;--------------------------------

; ---- 欢迎页 ----
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 BiliDesktop"
!define MUI_WELCOMEPAGE_TEXT "这将安装 BiliDesktop —— 哔哩哔哩桌面客户端。$\r$\n$\r$\n基于 Electron + React 的第三方 B 站客户端：$\r$\n  · 首页个性化推荐、分区浏览、搜索$\r$\n  · 弹幕播放器（倍速 / 清晰度 / Hi-Res 无损音轨）$\r$\n  · 直播、关注动态、消息中心$\r$\n$\r$\n点击「下一步」继续。"

; ---- 目录选择页 ----
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择 BiliDesktop 的安装位置。$\r$\n建议安装到非系统盘（例如 E:\bilidesktop），方便整体备份或迁移。"

; ---- 安装过程页 ----
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"

; ---- 完成页 ----
!define MUI_FINISHPAGE_TITLE "BiliDesktop 安装完成"
!define MUI_FINISHPAGE_TEXT "BiliDesktop 已成功安装。$\r$\n$\r$\n所有用户数据（登录态、设置、缓存）都会保存在程序目录下的 userdata 文件夹中，整个文件夹可以直接拷走。"
!define MUI_FINISHPAGE_RUN_TEXT "立即运行 BiliDesktop"
