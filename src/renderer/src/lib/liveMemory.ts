/**
 * 直播间记忆。
 *
 * 需求：在直播间里切到别的分区（比如去首页看一眼），再点回「直播」，
 * 应该还在刚才那个直播间，而不是退回房间列表。只有真正去看视频时
 * 才退出直播间。
 *
 * 为什么不能只靠组件 state：Live 页面卸载时 React 会丢掉所有 state，
 * 回来时 playingRoom 重新从 URL 初始化 —— URL 里没有 room 参数就变成
 * 「没在播放」。
 *
 * 为什么不用 localStorage：刷新页面/重启应用后不该自动回到上次的
 * 直播间（用户可能早就不想看了）。只要「本次会话内」记住就行。
 *
 * 所以用模块级变量：生命周期跟随渲染进程，跨路由切换存活，
 * 刷新即清空 —— 正好符合需求。
 */

let lastRoom: number | null = null

/** 记录当前正在看的直播间 */
export function rememberLiveRoom(roomId: number | null): void {
  lastRoom = roomId && roomId > 0 ? roomId : null
}

/** 取出上次看的直播间（没看过返回 null） */
export function getRememberedLiveRoom(): number | null {
  return lastRoom
}

/** 清空记忆（真正退出直播场景时调用） */
export function clearRememberedLiveRoom(): void {
  lastRoom = null
}
