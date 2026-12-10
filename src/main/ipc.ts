/**
 * IPC 处理器注册：把 B 站接口能力暴露给渲染进程
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { IPC } from '../shared/ipc'
import * as content from './bili/content'
import * as extras from './bili/extras'
import * as user from './bili/user'
import * as message from './bili/message'
import * as live from './bili/live'
import * as charge from './bili/charge'
import { checkForUpdates, downloadUpdate, getUpdateState, quitAndInstall } from './updater'
import { clearCache, getCacheSize } from './cacheManager'
import { getPlayProgress, savePlayProgress, clearPlayProgress } from './playProgress'
import { addLiveHistory, clearLiveHistory, getLiveHistory } from './liveHistory'
import {
  addRepo,
  fetchRepoPlugins,
  installPluginFromRepo,
  listRepos,
  removeRepo
} from './pluginMarket'
import { fetchEmotes } from './bili/emotes'
import { openBiliLoginWindow } from './loginWindow'
import { fetchLiveSubtitle } from './bili/liveSubtitle'
import { getOrCreateDanmuClient, closeDanmuClient, closeAllDanmuClients } from './bili/liveDanmu'
import { BiliApiError, getCookieHeader } from './bili/http'
import {
  cancelDownload,
  startDownload,
  refreshTaskFiles,
  removeTask,
  clearFinishedTasks,
  getFfmpegStatus
} from './download'
import { getSettings, saveSettings } from './settings'
import {
  scanPlugins,
  getPluginStates,
  setPluginEnabled,
  setPluginSetting,
  removePlugin,
  importPluginFromDir,
  pluginStorageGet,
  pluginStorageSet,
  pluginStorageRemove
} from './plugins'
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

  /* 打开 B 站官方登录窗口。极验在我们自己的渲染进程里跑不起来
   * （详见 src/main/loginWindow.ts 顶部注释），改成让 B 站官方页面去跑。 */
  ipcMain.handle(IPC.LOGIN_WEB_WINDOW, async () => {
    const ok = await openBiliLoginWindow(getWindow())
    if (!ok) return { ok: false, error: '登录未完成' }
    const info = await user.fetchUserInfo()
    if (!info) return { ok: false, error: '登录成功但获取用户信息失败' }
    getWindow()?.webContents.send(IPC.LOGIN_EVENT, 'confirmed')
    return { ok: true, data: info }
  })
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
    (
      _e,
      params: { keyword: string; page?: number; type?: 'video' | 'user' | 'live'; order?: string }
    ) =>
      safe(async () => {
        if (params.type === 'user') {
          return await content.searchUsers({ keyword: params.keyword, page: params.page })
        }
        if (params.type === 'live') {
          return await content.searchLives({ keyword: params.keyword, page: params.page })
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
  ipcMain.handle(IPC.VIDEO_RELATED, (_e, bvid: string) =>
    safe(() => content.fetchRelatedVideos(bvid))
  )
  /* ---------- 充电 ---------- */
  ipcMain.handle(IPC.CHARGE_BALANCE, () => safe(() => charge.getBcoinBalance()))
  ipcMain.handle(IPC.CHARGE_PAY, (_e, p: { upMid: number; bpNum: number; aid?: number }) =>
    safe(() => charge.chargeWithBcoin(p.upMid, p.bpNum, p.aid))
  )
  ipcMain.handle(IPC.CHARGE_RELATION, (_e, upMid: number) =>
    safe(() => charge.getChargeRelation(upMid))
  )
  /* ---------- 自动更新 ---------- */
  ipcMain.handle(IPC.UPDATE_CHECK, () => safe(() => checkForUpdates(false)))
  ipcMain.handle(IPC.UPDATE_DOWNLOAD, () => safe(() => downloadUpdate()))
  ipcMain.handle(IPC.UPDATE_INSTALL, () => safe(async () => quitAndInstall()))
  ipcMain.handle(IPC.UPDATE_STATE, () => safe(async () => getUpdateState()))
  /* ---------- 缓存管理 ----------
   * 只读缓存大小、清缓存，不碰 Cookie / localStorage，
   * 用户点「清理缓存」不会掉登录态。
   *
   * 渲染层的页面数据缓存由渲染层自己清（模块作用域里的 Map，
   * 主进程够不着），所以清理按钮的点击处理里会一起调 clearPageCache()。 */
  ipcMain.handle(IPC.APP_CACHE_SIZE, () => safe(async () => getCacheSize()))
  ipcMain.handle(IPC.APP_CACHE_CLEAR, () => safe(async () => {
    await clearCache()
    /* 清完返回最新占用，界面可以直接显示「已清理到 0」 */
    return getCacheSize()
  }))
  /* ---------- 本地播放进度（跨会话续播） ----------
   * 纯本地存储，不依赖登录态。未登录用户也能续播。 */
  ipcMain.handle(IPC.PLAY_PROGRESS_GET, (_e, p: { bvid: string; cid: number }) =>
    safe(async () => getPlayProgress(p.bvid, p.cid))
  )
  ipcMain.handle(
    IPC.PLAY_PROGRESS_SAVE,
    (_e, p: { bvid: string; cid: number; position: number; duration: number }) =>
      safe(async () => {
        savePlayProgress(p.bvid, p.cid, p.position, p.duration)
        return true
      })
  )
  ipcMain.handle(IPC.PLAY_PROGRESS_CLEAR, (_e, p: { bvid: string; cid: number }) =>
    safe(async () => {
      clearPlayProgress(p.bvid, p.cid)
      return true
    })
  )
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

  ipcMain.handle(IPC.DOWNLOAD_FFMPEG_STATUS, () => safe(async () => getFfmpegStatus()))
  ipcMain.handle(IPC.DOWNLOAD_OPEN_DIR, (_e, filePath?: string) =>
    safe(async () => {
      const settings = getSettings()
      if (filePath) shell.showItemInFolder(filePath)
      else await shell.openPath(settings.downloadDir)
      return true
    })
  )

  // ============ 直播 ============
  ipcMain.handle(IPC.LIVE_AREAS, () => safe(() => live.fetchLiveAreas()))

  ipcMain.handle(IPC.LIVE_RECOMMEND, (_e, p: { page?: number; pageSize?: number }) =>
    safe(() => live.fetchLiveRecommend(p ?? {}))
  )

  ipcMain.handle(
    IPC.LIVE_BY_AREA,
    (_e, p: { parentAreaId?: number; areaId?: number; page?: number; pageSize?: number }) =>
      safe(() => live.fetchLiveByArea(p ?? {}))
  )

  ipcMain.handle(IPC.LIVE_ROOM_INFO, (_e, roomId: number) =>
    safe(() => live.fetchLiveRoomInfo(roomId))
  )

  ipcMain.handle(IPC.LIVE_ANCHOR, (_e, uid: number) => safe(() => live.fetchLiveAnchor(uid)))

  ipcMain.handle(IPC.LIVE_PLAY, (_e, roomId: number, qn?: number) =>
    safe(() => live.fetchLivePlayUrl(roomId, qn))
  )

  /* 弹幕连接：主进程持有 WebSocket，解析后把统一结构推给渲染进程。
   * 这样做的好处是解压（zlib/brotli）和二进制解析不用在渲染进程做，
   * 也不受页面切走时的节流影响。 */
  ipcMain.handle(IPC.LIVE_DANMU_START, (e, roomId: number) =>
    safe(async () => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const client = getOrCreateDanmuClient(roomId)

      // 先清掉旧监听，避免重复连接时叠加
      client.removeAllListeners('message')
      client.removeAllListeners('stats')
      client.removeAllListeners('status')

      client.on('message', (msg) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC.LIVE_DANMU_MSG, { roomId, msg })
        }
      })
      client.on('stats', (stats) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC.LIVE_DANMU_STATS, { roomId, stats })
        }
      })
      client.on('status', (state: string, detail?: string) => {
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC.LIVE_DANMU_STATUS, { roomId, state, detail })
        }
      })

      void client.connect()
      return true
    })
  )

  ipcMain.handle(IPC.LIVE_DANMU_STOP, (_e, roomId: number) =>
    safe(async () => {
      closeDanmuClient(roomId)
      return true
    })
  )

  ipcMain.handle(IPC.LIVE_EMOTES, (_e, roomId?: number) =>
    safe(() => fetchEmotes(roomId ?? 0))
  )
  ipcMain.handle(
    IPC.LIVE_SEND_DANMAKU,
    (_e, p: { roomId: number; text: string; color?: number }) =>
      safe(() => extras.sendLiveDanmaku(p.roomId, p.text, p.color))
  )
  /* ---------- 直播观看历史 ---------- */
  ipcMain.handle(IPC.LIVE_HISTORY_ADD, (_e, item: Parameters<typeof addLiveHistory>[0]) =>
    safe(async () => addLiveHistory(item))
  )
  ipcMain.handle(IPC.LIVE_HISTORY_LIST, () => safe(async () => getLiveHistory()))
  ipcMain.handle(IPC.LIVE_HISTORY_CLEAR, () => safe(async () => clearLiveHistory()))
  ipcMain.handle(IPC.LIVE_SUBTITLE, (_e, roomId: number) =>
    safe(() => fetchLiveSubtitle(roomId))
  )

  ipcMain.handle(IPC.PLUGIN_LIST, () => safe(async () => scanPlugins()))
  /* ---------- 插件市场 ---------- */
  ipcMain.handle(IPC.MARKET_REPOS, () => safe(async () => listRepos()))
  ipcMain.handle(IPC.MARKET_ADD_REPO, (_e, input: string) => safe(async () => addRepo(input)))
  ipcMain.handle(IPC.MARKET_REMOVE_REPO, (_e, repo: string) => safe(async () => removeRepo(repo)))
  ipcMain.handle(IPC.MARKET_FETCH, (_e, repo: string) => safe(() => fetchRepoPlugins(repo)))
  ipcMain.handle(IPC.MARKET_INSTALL, (_e, p: { repo: string; id: string }) =>
    safe(() => installPluginFromRepo(p.repo, p.id))
  )

  ipcMain.handle(IPC.PLUGIN_SET_ENABLED, (_e, p: { id: string; enabled: boolean }) =>
    safe(async () => setPluginEnabled(p.id, p.enabled))
  )

  ipcMain.handle(
    IPC.PLUGIN_SET_SETTING,
    (_e, p: { id: string; key: string; value: boolean | string | number }) =>
      safe(async () => setPluginSetting(p.id, p.key, p.value))
  )

  ipcMain.handle(IPC.PLUGIN_REMOVE, (_e, id: string) => safe(async () => removePlugin(id)))

  ipcMain.handle(IPC.PLUGIN_IMPORT, async (e) =>
    safe(async () => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const result = await dialog.showOpenDialog(win ?? undefined!, {
        title: '选择插件目录（含 plugin.json）',
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, error: '已取消' }
      }
      return importPluginFromDir(result.filePaths[0])
    })
  )

  ipcMain.handle(IPC.PLUGIN_OPEN_DIR, () =>
    safe(async () => {
      const dir = join(app.getPath('userData'), 'plugins')
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      await shell.openPath(dir)
      return true
    })
  )

  ipcMain.handle(IPC.PLUGIN_STORAGE_GET, (_e, p: { id: string; key: string }) =>
    safe(async () => pluginStorageGet(p.id, p.key))
  )

  ipcMain.handle(
    IPC.PLUGIN_STORAGE_SET,
    (_e, p: { id: string; key: string; value: unknown }) =>
      safe(async () => {
        pluginStorageSet(p.id, p.key, p.value)
        return true
      })
  )

  ipcMain.handle(IPC.PLUGIN_STORAGE_REMOVE, (_e, p: { id: string; key: string }) =>
    safe(async () => {
      pluginStorageRemove(p.id, p.key)
      return true
    })
  )

  ipcMain.handle(IPC.PLUGIN_LOG, (_e, p: { id: string; args: unknown[] }) =>
    safe(async () => {
      // 插件日志落到主进程控制台，便于排查
      console.log(`[plugin:${p.id}]`, ...p.args)
      return true
    })
  )

  /* 读取插件源码。渲染进程不能直接读 fs，所以由主进程读好传过去。
   * 只允许读已扫描到的插件目录内的文件，防目录穿越。 */
  ipcMain.handle(IPC.PLUGIN_READ_SOURCE, (_e, id: string) =>
    safe(async () => {
      const st = getPluginStates().find((s) => s.manifest.id === id)
      if (!st) throw new Error('插件不存在')
      const mainPath = join(st.dir, st.manifest.main)
      // 确认目标文件确实在插件目录内
      const normalized = resolve(mainPath)
      const base = resolve(st.dir)
      if (!normalized.startsWith(base)) throw new Error('非法的插件入口路径')
      if (!existsSync(normalized)) throw new Error('入口文件不存在')
      return readFileSync(normalized, 'utf8')
    })
  )

  // 应用退出时断开所有直播弹幕连接
  app.on('before-quit', () => {
    closeAllDanmuClients()
  })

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
