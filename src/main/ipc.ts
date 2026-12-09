/**
 * IPC 处理器注册：把 B 站接口能力暴露给渲染进程
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '../shared/ipc'
import * as content from './bili/content'
import * as extras from './bili/extras'
import * as user from './bili/user'
import * as message from './bili/message'
import { BiliApiError } from './bili/http'
import { cancelDownload, startDownload, refreshTaskFiles, removeTask, clearFinishedTasks } from './download'
import { getSettings, saveSettings } from './settings'
import type { AppSettings } from '../shared/types'

type WindowGetter = () => BrowserWindow | null

/** 统一包装：把异常转成可序列化结果，避免渲染进程收到裸错误 */
async function safe<T>(fn: () => Promise<T>): Promise<{ ok: true; data: T } | { ok: false; error: string; code?: number }> {
  try {
    const data = await fn()
    return { ok: true, data }
  } catch (err) {
    if (err instanceof BiliApiError) {
      return { ok: false, error: err.message, code: err.code }
    }
    return { ok: false, error: (err as Error).message || '未知错误' }
  }
}

export function registerIpcHandlers(getWindow: WindowGetter): void {
  // ============ 登录 ============
  ipcMain.handle(IPC.LOGIN_QR_CREATE, () => safe(() => user.createQrCode()))

  ipcMain.handle(IPC.LOGIN_QR_POLL, (_e, key: string) =>
    safe(async () => {
      const state = await user.pollQrCode(key)
      if (state.status === 'confirmed') {
        getWindow()?.webContents.send(IPC.LOGIN_EVENT, 'confirmed')
      }
      return state
    })
  )

  ipcMain.handle(IPC.LOGIN_COOKIE_SET, (_e, cookie: string) =>
    safe(async () => {
      await user.setCookiesFromString(cookie)
      const info = await user.fetchUserInfo()
      if (!info) throw new Error('Cookie 无效或已过期')
      getWindow()?.webContents.send(IPC.LOGIN_EVENT, 'confirmed')
      return info
    })
  )

  ipcMain.handle(IPC.LOGIN_LOGOUT, () =>
    safe(async () => {
      await user.logout()
      getWindow()?.webContents.send(IPC.LOGIN_EVENT, 'logout')
      return true
    })
  )

  ipcMain.handle(IPC.LOGIN_NAV_GET, () => safe(() => user.fetchUserInfo()))

  ipcMain.handle(IPC.LOGIN_CAPTCHA, () => safe(() => user.fetchCaptcha()))
  ipcMain.handle(IPC.LOGIN_SMS_SEND, (_e, p: { cid: string; tel: string; token: string; challenge: string; validate: string; seccode: string }) =>
    safe(() => user.sendSmsCode(p))
  )
  ipcMain.handle(IPC.LOGIN_SMS_LOGIN, (_e, p: { cid: string; tel: string; code: string; token: string; challenge: string; validate: string; seccode: string }) =>
    safe(async () => {
      const info = await user.loginBySms(p)
      getWindow()?.webContents.send(IPC.LOGIN_EVENT, 'confirmed')
      return info
    })
  )

  // ============ 内容 ============
  ipcMain.handle(
    IPC.VIDEO_RECOMMEND,
    (_e, params: { page?: number; freshIdx?: number; freshType?: number }) =>
      safe(() => content.fetchRecommend(params ?? {}))
  )

  ipcMain.handle(IPC.VIDEO_POPULAR, (_e, params: { page?: number }) =>
    safe(() => content.fetchPopular(params?.page ?? 1))
  )

  ipcMain.handle(IPC.VIDEO_REGION, (_e, params: { tid: number; name?: string; page?: number }) =>
    safe(() => content.fetchRegion(params))
  )

  ipcMain.handle(
    IPC.VIDEO_SEARCH,
    (_e, params: { keyword: string; page?: number; type?: 'video' | 'user'; order?: string }) =>
      safe(async () => {
        if (params.type === 'user') {
          return await content.searchUsers({ keyword: params.keyword, page: params.page })
        }
        return await content.searchVideos({
          keyword: params.keyword,
          page: params.page,
          order: params.order
        })
      })
  )

  /* 搜索联想词：输入框实时提示用。失败返回空数组（不阻塞搜索） */
  ipcMain.handle(IPC.SEARCH_SUGGEST, (_e, term: string) =>
    safe(() => content.fetchSearchSuggest(term))
  )
  /* 搜索热词：输入框聚焦且无内容时展示 */
  ipcMain.handle(IPC.SEARCH_HOTWORDS, () => safe(() => content.fetchSearchHotwords()))

  ipcMain.handle(IPC.VIDEO_DETAIL, (_e, bvid: string) => safe(() => content.fetchVideoDetail(bvid)))

  ipcMain.handle(IPC.VIDEO_PLAYURL, (_e, params: { bvid: string; cid: number; quality?: number }) =>
    safe(() => content.fetchPlayUrl(params))
  )

  ipcMain.handle(
    IPC.VIDEO_DANMAKU,
    (_e, params: { cid: number; aid?: number; duration?: number }) =>
      safe(() => content.fetchDanmaku(params.cid, params.aid, params.duration))
  )
  ipcMain.handle(IPC.VIDEO_TAGS, (_e, bvid: string) => safe(() => content.fetchVideoTags(bvid)))
  ipcMain.handle(IPC.VIDEO_SHOT, (_e, p: { bvid: string; cid: number }) =>
    safe(() => content.fetchVideoShot(p))
  )
  ipcMain.handle(
    IPC.DANMAKU_SEND,
    (
      _e,
      p: { cid: number; bvid: string; text: string; time: number; color?: number; fontSize?: 18 | 25 | 36; mode?: 1 | 4 | 5 }
    ) => safe(() => extras.sendDanmaku(p))
  )

  // ============ 评论区 ============
  ipcMain.handle(
    IPC.COMMENT_LIST,
    (_e, params: { aid: number; oidStr?: string; page?: number; sort?: number; upperMid?: number; type?: number }) =>
      safe(() => extras.fetchComments(params))
  )
  ipcMain.handle(
    IPC.COMMENT_REPLIES,
    (_e, params: { aid: number; root: number; page?: number; upperMid?: number; type?: number }) =>
      safe(() => extras.fetchCommentReplies(params))
  )
  ipcMain.handle(
    IPC.COMMENT_ADD,
    (_e, params: { aid: number; oidStr?: string; message: string; root?: number; parent?: number; type?: number }) =>
      safe(() => extras.postComment(params))
  )
  ipcMain.handle(
    IPC.COMMENT_LIKE,
    (_e, params: { aid: number; rpid: number; like: boolean; type?: number }) => safe(() => extras.likeComment(params))
  )

  // ============ 三连 ============
  ipcMain.handle(IPC.VIDEO_RELATION, (_e, aid: number) => safe(() => extras.fetchVideoRelation(aid)))
  ipcMain.handle(IPC.VIDEO_LIKE, (_e, p: { aid: number; like: boolean }) =>
    safe(() => extras.likeVideo(p.aid, p.like))
  )
  ipcMain.handle(IPC.VIDEO_COIN, (_e, p: { aid: number; multiply: 1 | 2; alsoLike?: boolean }) =>
    safe(() => extras.coinVideo(p.aid, p.multiply, p.alsoLike ?? true))
  )
  ipcMain.handle(IPC.VIDEO_FAV, (_e, p: { aid: number; add: boolean; mediaId: number }) =>
    safe(() => extras.favVideo(p.aid, p.add, p.mediaId))
  )
  ipcMain.handle(IPC.VIDEO_TRIPLE, (_e, aid: number) => safe(() => extras.tripleVideo(aid)))

  // ============ 字幕 ============
  ipcMain.handle(IPC.SUBTITLE_LIST, (_e, p: { bvid: string; cid: number; aid: number }) =>
    safe(() => extras.fetchSubtitles(p))
  )
  ipcMain.handle(IPC.SUBTITLE_BODY, (_e, url: string) => safe(() => extras.fetchSubtitleBody(url)))

  // ============ UP 主空间 ============
  ipcMain.handle(IPC.UP_INFO, (_e, mid: number) => safe(() => extras.fetchUpInfo(mid)))
  ipcMain.handle(IPC.UP_VIDEOS, (_e, p: { mid: number; page?: number; order?: 'pubdate' | 'click' | 'stow' }) =>
    safe(() => extras.fetchUpVideos(p))
  )

  // ============ 关注 ============
  ipcMain.handle(IPC.FOLLOW_STATE, (_e, mid: number) => safe(() => extras.fetchFollowState(mid)))
  ipcMain.handle(IPC.FOLLOW_SET, (_e, p: { mid: number; follow: boolean }) =>
    safe(() => extras.setFollow(p.mid, p.follow))
  )
  ipcMain.handle(IPC.FOLLOWINGS, (_e, p: { mid: number; page?: number }) =>
    safe(() => extras.fetchFollowings(p))
  )
  ipcMain.handle(IPC.FOLLOWERS, (_e, p: { mid: number; page?: number }) =>
    safe(() => extras.fetchFollowers(p))
  )
  ipcMain.handle(IPC.FOLLOW_BATCH, (_e, p: { mids: number[]; follow: boolean }) =>
    safe(() => extras.batchModifyFollowing(p))
  )
  ipcMain.handle(IPC.FANS_REMOVE, (_e, p: { mids: number[] }) => safe(() => extras.removeFans(p)))

  // ============ 动态 ============
  ipcMain.handle(IPC.DYNAMIC_FEED, (_e, p: { offset?: string; type?: 'all' | 'video' }) =>
    safe(() => extras.fetchDynamicFeed(p ?? {}))
  )
  ipcMain.handle(IPC.DYNAMIC_SPACE, (_e, p: { mid: number; offset?: string }) =>
    safe(() => extras.fetchSpaceDynamic(p))
  )
  ipcMain.handle(IPC.DYNAMIC_DETAIL, (_e, id: string) => safe(() => extras.fetchDynamicDetail(id)))
  ipcMain.handle(IPC.DYNAMIC_LIKE, (_e, p: { dynamicId: string; like: boolean }) =>
    safe(() => extras.likeDynamic(p))
  )

  // ============ 消息 ============
  ipcMain.handle(IPC.MSG_UNREAD, () => safe(() => message.fetchMsgUnread()))
  ipcMain.handle(IPC.MSG_REPLY, (_e, p: { page?: number }) => safe(() => message.fetchReplyMsgs(p ?? {})))
  ipcMain.handle(IPC.MSG_AT, (_e, p: { page?: number }) => safe(() => message.fetchAtMsgs(p ?? {})))
  ipcMain.handle(IPC.MSG_LIKE, (_e, p: { page?: number }) => safe(() => message.fetchLikeMsgs(p ?? {})))
  ipcMain.handle(IPC.MSG_SESSIONS, (_e, p: { page?: number; endTs?: number }) =>
    safe(() => message.fetchMsgSessions(p ?? {}))
  )
  ipcMain.handle(IPC.MSG_HISTORY, (_e, p: { talkerId: number; endSeqno?: number }) =>
    safe(() => message.fetchMsgHistory(p))
  )
  ipcMain.handle(IPC.MSG_SEND, (_e, p: { talkerId: number; text: string }) =>
    safe(() => message.sendPrivateMsg(p))
  )

  // ============ 用户数据 ============
  ipcMain.handle(IPC.USER_FAVLIST, () =>
    safe(async () => {
      const info = await user.fetchUserInfo()
      if (!info) throw new Error('请先登录')
      return await user.fetchFavFolders(info.mid)
    })
  )

  ipcMain.handle(IPC.USER_FAV_CONTENT, (_e, params: { mediaId: number; page?: number }) =>
    safe(() => user.fetchFavContent(params))
  )
  ipcMain.handle(IPC.USER_FAV_CREATE, (_e, p: { title: string; privacy: 0 | 1 }) =>
    safe(() => extras.createFavFolder(p))
  )
  ipcMain.handle(IPC.USER_FAV_EDIT, (_e, p: { mediaId: number; title: string; privacy: 0 | 1 }) =>
    safe(() => extras.editFavFolder(p))
  )

  ipcMain.handle(IPC.USER_HISTORY, (_e, params: { page?: number; maxAid?: number }) =>
    safe(() => user.fetchHistory(params ?? {}))
  )
  ipcMain.handle(
    IPC.USER_HISTORY_REPORT,
    (
      _e,
      params: {
        aid: number
        cid: number
        bvid?: string
        playedTime: number
        startTs?: number
        /** 是否首次播放（需要 click 登记） */
        first?: boolean
      }
    ) =>
      safe(async () => {
        if (params.first) {
          await user.reportHistoryClick({
            aid: params.aid,
            cid: params.cid,
            bvid: params.bvid
          })
        }
        await user.reportHistoryHeartbeat({
          aid: params.aid,
          cid: params.cid,
          bvid: params.bvid,
          playedTime: params.playedTime,
          startTs: params.startTs
        })
      })
  )

  ipcMain.handle(IPC.USER_TOVIEW, () => safe(() => user.fetchToView()))
  ipcMain.handle(IPC.USER_TOVIEW_ADD, (_e, aid: number) => safe(() => user.addToView(aid)))
  ipcMain.handle(IPC.USER_TOVIEW_DEL, (_e, aid: number) => safe(() => user.removeToView(aid)))

  // ============ 下载 ============
  ipcMain.handle(
    IPC.DOWNLOAD_START,
    (_e, params: { bvid: string; cid: number; title: string; quality?: number }) =>
      safe(async () => {
        const settings = getSettings()
        const info = await content.fetchPlayUrl({
          bvid: params.bvid,
          cid: params.cid,
          quality: params.quality ?? settings.preferQuality
        })
        return await startDownload(
          info,
          { bvid: params.bvid, cid: params.cid, title: params.title },
          settings.downloadDir,
          params.quality ?? settings.preferQuality
        )
      })
  )

  ipcMain.handle(IPC.DOWNLOAD_CANCEL, (_e, id: string) => safe(async () => cancelDownload(id)))

  /* 列出任务时顺带校验文件是否还在。
   * 用户在资源管理器里删了文件后打开下载面板，就能立刻看到状态变成「文件已丢失」，
   * 而不是一直显示「已完成」。 */
  ipcMain.handle(IPC.DOWNLOAD_LIST, () => safe(async () => refreshTaskFiles()))

  ipcMain.handle(IPC.DOWNLOAD_REMOVE, (_e, id: string) => safe(async () => removeTask(id)))

  ipcMain.handle(IPC.DOWNLOAD_CLEAR_FINISHED, () => safe(async () => clearFinishedTasks()))

  ipcMain.handle(IPC.DOWNLOAD_OPEN_DIR, (_e, filePath?: string) =>
    safe(async () => {
      const settings = getSettings()
      if (filePath) shell.showItemInFolder(filePath)
      else await shell.openPath(settings.downloadDir)
      return true
    })
  )

  // ============ 设置 ============
  ipcMain.handle(IPC.SETTINGS_GET, () => safe(async () => getSettings()))

  ipcMain.handle(IPC.SETTINGS_SET, (_e, patch: Partial<AppSettings>) =>
    safe(async () => saveSettings(patch))
  )

  ipcMain.handle(IPC.SETTINGS_PICK_DIR, () =>
    safe(async () => {
      const win = getWindow()
      const options = {
        properties: ['openDirectory' as const, 'createDirectory' as const],
        title: '选择下载目录'
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      if (result.canceled || result.filePaths.length === 0) return null
      return saveSettings({ downloadDir: result.filePaths[0] }).downloadDir
    })
  )

  // ============ 窗口 ============
  ipcMain.handle(IPC.WINDOW_MINIMIZE, () => getWindow()?.minimize())
  ipcMain.handle(IPC.WINDOW_MAXIMIZE, () => {
    const win = getWindow()
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })
  ipcMain.handle(IPC.WINDOW_CLOSE, () => getWindow()?.close())
  // 自绘标题栏需要知道当前是否最大化，用于切换「最大化/还原」图标
  ipcMain.handle(IPC.WINDOW_IS_MAXIMIZED, () => safe(async () => getWindow()?.isMaximized() ?? false))

  // 渲染进程回传「关闭确认」弹窗的选择
  ipcMain.handle(
    IPC.WINDOW_CLOSE_RESULT,
    (e, payload: { action: 'tray' | 'quit'; remember: boolean }) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (payload.remember) {
        saveSettings({ closeAction: payload.action })
      }
      if (payload.action === 'quit') {
        // 走正常退出流程（触发 before-quit 的 Cookie flush）
        app.quit()
      } else {
        // 隐藏到托盘并暂停播放
        win?.webContents.send(IPC.WINDOW_HIDDEN_PAUSE)
        win?.hide()
      }
      return true
    }
  )
  ipcMain.handle(IPC.WINDOW_OPEN_EXTERNAL, (_e, url: string) =>
    safe(async () => {
      if (!/^https?:\/\//.test(url)) throw new Error('非法链接')
      await shell.openExternal(url)
      return true
    })
  )

  // 兼容旧调用：窗口按钮已改为自绘（frame:false），无原生 overlay 可设。
  // 直接返回 false，避免 setTitleBarOverlay 在无边框窗口上抛错。
  ipcMain.handle(IPC.WINDOW_SET_OVERLAY, () => false)
}
