/**
 * Preload：通过 contextBridge 安全暴露主进程能力给渲染进程
 */
import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  AppSettings,
  CommentPage,
  DanmakuItem,
  DownloadTask,
  DynamicItem,
  FavFolder,
  FollowState,
  FollowUser,
  AtMsg,
  CacheSize,
  FfmpegStatus,
  PlayProgress,
  LikeMsg,
  MsgItem,
  MsgSession,
  MsgUnread,
  Paged,
  ReplyMsg,
  PlayInfo,
  QrLoginState,
  RecommendItem,
  SearchUser,
  SearchVideo,
  SubtitleCue,
  SubtitleTrack,
  UpSpace,
  UserInfo,
  VideoCard,
  VideoDetail,
  VideoRelation,
  VideoShot,
  LiveArea,
  LiveRoom,
  LivePlayInfo,
  LiveDanmuMsg,
  LiveRoomStats,
  EmoteMap,
  UpdateState,
  LiveHistoryItem,
  LiveSubtitleResult
} from '../shared/types'
import type { MarketPlugin, MarketRepo, PluginState } from '../shared/plugin'

/** 主进程统一返回的结果包装 */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string; code?: number }

function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, ...args)
}

const api = {
  // ---------- 登录 ----------
  login: {
    qrCreate: () => invoke<QrLoginState>(IPC.LOGIN_QR_CREATE),
    qrPoll: (key: string) => invoke<QrLoginState>(IPC.LOGIN_QR_POLL, key),
    setCookie: (cookie: string) => invoke<UserInfo>(IPC.LOGIN_COOKIE_SET, cookie),
    logout: () => invoke<boolean>(IPC.LOGIN_LOGOUT),
    nav: () => invoke<UserInfo | null>(IPC.LOGIN_NAV_GET),
    captcha: () => invoke<{ type: string; token: string; gt: string; challenge: string }>(IPC.LOGIN_CAPTCHA),
    smsSend: (params: { cid: string; tel: string; token: string; challenge: string; validate: string; seccode: string }) =>
      invoke<void>(IPC.LOGIN_SMS_SEND, params),
    smsLogin: (params: { cid: string; tel: string; code: string; token: string; challenge: string; validate: string; seccode: string }) =>
      invoke<UserInfo>(IPC.LOGIN_SMS_LOGIN, params),
    /** 打开 B 站官方登录窗口（推荐：绕开极验兼容问题） */
    openWebLogin: () => invoke<UserInfo>(IPC.LOGIN_WEB_WINDOW),
    onEvent: (cb: (event: 'confirmed' | 'logout') => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, ev: 'confirmed' | 'logout'): void => cb(ev)
      ipcRenderer.on(IPC.LOGIN_EVENT, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC.LOGIN_EVENT, handler)
      }
    }
  },

  // ---------- 内容 ----------
  recommend: (params: { page?: number; freshIdx?: number; freshType?: number }) =>
    invoke<RecommendItem[]>(IPC.VIDEO_RECOMMEND, params),
  popular: (params: { page?: number }) => invoke<Paged<VideoCard>>(IPC.VIDEO_POPULAR, params),
  region: (params: { tid: number; name?: string; page?: number }) =>
    invoke<Paged<VideoCard>>(IPC.VIDEO_REGION, params),
  search: <T>(params: { keyword: string; page?: number; type?: 'video' | 'user' | 'live'; order?: string }) =>
    invoke<Paged<T>>(IPC.VIDEO_SEARCH, params),
  /** 搜索联想词（输入辅助，失败返回空数组） */
  searchSuggest: (term: string) => invoke<string[]>(IPC.SEARCH_SUGGEST, term),
  /** 搜索热词（无输入时展示） */
  searchHotwords: () => invoke<string[]>(IPC.SEARCH_HOTWORDS),
  detail: (bvid: string) => invoke<VideoDetail>(IPC.VIDEO_DETAIL, bvid),
  playUrl: (params: { bvid: string; cid: number; quality?: number }) =>
    invoke<PlayInfo>(IPC.VIDEO_PLAYURL, params),
  danmaku: (params: { cid: number; aid?: number; duration?: number }) =>
    invoke<DanmakuItem[]>(IPC.VIDEO_DANMAKU, params),
  tags: (bvid: string) => invoke<{ id: number; name: string }[]>(IPC.VIDEO_TAGS, bvid),
  related: (bvid: string) => invoke<VideoCard[]>(IPC.VIDEO_RELATED, bvid),
  /* ---------- 自动更新 ---------- */
  update: {
    /** 检查新版本（silent 内部用；界面主动检查走这个） */
    check: () => invoke<UpdateState>(IPC.UPDATE_CHECK),
    /** 开始下载 */
    download: () => invoke<UpdateState>(IPC.UPDATE_DOWNLOAD),
    /** 退出并安装 */
    install: () => invoke<boolean>(IPC.UPDATE_INSTALL),
    /** 查询当前状态 */
    state: () => invoke<UpdateState>(IPC.UPDATE_STATE),
    /** 订阅状态推送，返回取消函数 */
    onState: (cb: (s: UpdateState) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, s: UpdateState): void => cb(s)
      ipcRenderer.on(IPC.UPDATE_STATE_PUSH, h)
      return () => ipcRenderer.removeListener(IPC.UPDATE_STATE_PUSH, h)
    }
  },
  /* ---------- 充电 ---------- */
  charge: {
    /** 查询 B 币余额（查不到返回 null，不阻断充电） */
    balance: () => invoke<number | null>(IPC.CHARGE_BALANCE),
    /** 用 B 币充电（aid 有值 = 视频充电，否则空间充电） */
    pay: (params: { upMid: number; bpNum: number; aid?: number }) =>
      invoke<{ orderNo: string; bpNum: number; status: number; msg: string }>(IPC.CHARGE_PAY, params),
    /** 查询是否已对该 UP 充电 */
    relation: (upMid: number) =>
      invoke<{ charging: boolean; privilegeType: number; dayCount?: number }>(IPC.CHARGE_RELATION, upMid)
  },
  videoShot: (params: { bvid: string; cid: number }) => invoke<VideoShot | null>(IPC.VIDEO_SHOT, params),
  sendDanmaku: (params: {
    cid: number
    bvid: string
    text: string
    time: number
    color?: number
    fontSize?: 18 | 25 | 36
    mode?: 1 | 4 | 5
  }) => invoke<void>(IPC.DANMAKU_SEND, params),

  // ---------- 评论区 ----------
  comments: (params: { aid: number; oidStr?: string; page?: number; sort?: number; upperMid?: number; type?: number }) =>
    invoke<CommentPage>(IPC.COMMENT_LIST, params),
  commentReplies: (params: { aid: number; root: number; page?: number; upperMid?: number; type?: number }) =>
    invoke<CommentPage>(IPC.COMMENT_REPLIES, params),
  postComment: (params: { aid: number; oidStr?: string; message: string; root?: number; parent?: number; type?: number }) =>
    invoke<void>(IPC.COMMENT_ADD, params),
  likeComment: (params: { aid: number; rpid: number; like: boolean; type?: number }) =>
    invoke<void>(IPC.COMMENT_LIKE, params),

  // ---------- 三连 ----------
  relation: (aid: number) => invoke<VideoRelation>(IPC.VIDEO_RELATION, aid),
  like: (params: { aid: number; like: boolean }) => invoke<void>(IPC.VIDEO_LIKE, params),
  coin: (params: { aid: number; multiply: 1 | 2; alsoLike?: boolean }) =>
    invoke<void>(IPC.VIDEO_COIN, params),
  favVideo: (params: { aid: number; add: boolean; mediaId: number }) =>
    invoke<void>(IPC.VIDEO_FAV, params),
  triple: (aid: number) =>
    invoke<{ like: boolean; coin: boolean; fav: boolean }>(IPC.VIDEO_TRIPLE, aid),

  // ---------- 字幕 ----------
  subtitleList: (params: { bvid: string; cid: number; aid: number }) =>
    invoke<{ list: SubtitleTrack[]; needLogin: boolean }>(IPC.SUBTITLE_LIST, params),
  subtitleBody: (url: string) => invoke<SubtitleCue[]>(IPC.SUBTITLE_BODY, url),

  // ---------- UP 主空间 ----------
  upInfo: (mid: number) => invoke<UpSpace>(IPC.UP_INFO, mid),
  upVideos: (params: {
    mid: number
    page?: number
    order?: 'pubdate' | 'click' | 'stow'
    /** 稿件标题关键词（在 UP 全部投稿内搜索）；不传表示列出全部 */
    keyword?: string
  }) =>
    invoke<{
      list: VideoCard[]
      page: { pageNum: number; pageSize: number; total: number }
      hasMore: boolean
      degraded: boolean
      reason?: string
    }>(IPC.UP_VIDEOS, params),

  // ---------- 关注 ----------
  followState: (mid: number) => invoke<FollowState>(IPC.FOLLOW_STATE, mid),
  setFollow: (params: { mid: number; follow: boolean }) => invoke<void>(IPC.FOLLOW_SET, params),
  followings: (params: { mid: number; page?: number }) =>
    invoke<{ list: FollowUser[]; total: number; hasMore: boolean }>(IPC.FOLLOWINGS, params),
  followers: (params: { mid: number; page?: number }) =>
    invoke<{ list: FollowUser[]; total: number; hasMore: boolean }>(IPC.FOLLOWERS, params),
  followBatch: (params: { mids: number[]; follow: boolean }) =>
    invoke<{ success: number; failed: number }>(IPC.FOLLOW_BATCH, params),
  fansRemove: (params: { mids: number[] }) =>
    invoke<{ success: number; failed: number }>(IPC.FANS_REMOVE, params),

  // ---------- 动态 ----------
  dynamicFeed: (params: { offset?: string; type?: 'all' | 'video' }) =>
    invoke<{ list: DynamicItem[]; offset: string; hasMore: boolean }>(IPC.DYNAMIC_FEED, params),
  dynamicSpace: (params: { mid: number; offset?: string }) =>
    invoke<{ list: DynamicItem[]; offset: string; hasMore: boolean }>(IPC.DYNAMIC_SPACE, params),
  dynamicDetail: (id: string) => invoke<DynamicItem | null>(IPC.DYNAMIC_DETAIL, id),

  dynamicLike: (params: { dynamicId: string; like: boolean }) =>
    invoke<void>(IPC.DYNAMIC_LIKE, params),

  // ---------- 消息 ----------
  msgUnread: () => invoke<MsgUnread>(IPC.MSG_UNREAD),
  msgReply: (params: { page?: number }) =>
    invoke<{ list: ReplyMsg[]; hasMore: boolean }>(IPC.MSG_REPLY, params),
  msgAt: (params: { page?: number }) => invoke<{ list: AtMsg[]; hasMore: boolean }>(IPC.MSG_AT, params),
  msgLike: (params: { page?: number }) =>
    invoke<{ list: LikeMsg[]; hasMore: boolean }>(IPC.MSG_LIKE, params),
  msgSessions: (params: { page?: number; endTs?: number }) =>
    invoke<{ list: MsgSession[]; hasMore: boolean }>(IPC.MSG_SESSIONS, params),
  msgHistory: (params: { talkerId: number; endSeqno?: number }) =>
    invoke<{ list: MsgItem[]; hasMore: boolean }>(IPC.MSG_HISTORY, params),
  msgSend: (params: { talkerId: number; text: string }) => invoke<void>(IPC.MSG_SEND, params),

  // ---------- 用户数据 ----------
  favFolders: () => invoke<FavFolder[]>(IPC.USER_FAVLIST),
  favContent: (params: { mediaId: number; page?: number }) => invoke<Paged<VideoCard>>(IPC.USER_FAV_CONTENT, params),
  favCreate: (params: { title: string; privacy: 0 | 1 }) =>
    invoke<{ id: number; title: string }>(IPC.USER_FAV_CREATE, params),
  favEdit: (params: { mediaId: number; title: string; privacy: 0 | 1 }) =>
    invoke<{ privacy: 0 | 1; attr?: number }>(IPC.USER_FAV_EDIT, params),
  history: (params: { page?: number; maxAid?: number }) =>
    invoke<Paged<VideoCard> & { nextKey: { max: number; viewAt: number } | null }>(IPC.USER_HISTORY, params),
  historyReport: (params: {
    aid: number
    cid: number
    bvid?: string
    playedTime: number
    startTs?: number
    first?: boolean
  }) => invoke<void>(IPC.USER_HISTORY_REPORT, params),
  toView: () => invoke<VideoCard[]>(IPC.USER_TOVIEW),
  toViewAdd: (aid: number) => invoke<boolean>(IPC.USER_TOVIEW_ADD, aid),
  toViewDel: (aid: number) => invoke<boolean>(IPC.USER_TOVIEW_DEL, aid),

  // ---------- 下载 ----------
  download: {
    start: (params: { bvid: string; cid: number; title: string; quality?: number }) =>
      invoke<DownloadTask>(IPC.DOWNLOAD_START, params),
    cancel: (id: string) => invoke<boolean>(IPC.DOWNLOAD_CANCEL, id),
    openDir: (filePath?: string) => invoke<boolean>(IPC.DOWNLOAD_OPEN_DIR, filePath),
    list: () => invoke<DownloadTask[]>(IPC.DOWNLOAD_LIST),
    remove: (id: string) => invoke<boolean>(IPC.DOWNLOAD_REMOVE, id),
    clearFinished: () => invoke<number>(IPC.DOWNLOAD_CLEAR_FINISHED),
    ffmpegStatus: () => invoke<FfmpegStatus>(IPC.DOWNLOAD_FFMPEG_STATUS),
    onProgress: (cb: (task: DownloadTask) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, task: DownloadTask): void => cb(task)
      ipcRenderer.on(IPC.DOWNLOAD_PROGRESS, handler)
      return (): void => {
        ipcRenderer.removeListener(IPC.DOWNLOAD_PROGRESS, handler)
      }
    }
  },

  // ---------- 设置 ----------
  settings: {
    get: () => invoke<AppSettings>(IPC.SETTINGS_GET),
    set: (patch: Partial<AppSettings>) => invoke<AppSettings>(IPC.SETTINGS_SET, patch),
    pickDir: () => invoke<string | null>(IPC.SETTINGS_PICK_DIR)
  },

  // ---------- 直播 ----------
  live: {
    areas: () => invoke<LiveArea[]>(IPC.LIVE_AREAS),
    recommend: (params: { page?: number; pageSize?: number }) =>
      invoke<LiveRoom[]>(IPC.LIVE_RECOMMEND, params),
    byArea: (params: { parentAreaId?: number; areaId?: number; page?: number; pageSize?: number }) =>
      invoke<LiveRoom[]>(IPC.LIVE_BY_AREA, params),
    roomInfo: (roomId: number) =>
      invoke<
        LiveRoom & {
          description: string
          liveStatus: number
          attention: number
          parentAreaName: string
          tags: string
          keyframe: string
        }
      >(IPC.LIVE_ROOM_INFO, roomId),
    anchor: (uid: number) =>
      invoke<{ name: string; face: string; sign: string }>(IPC.LIVE_ANCHOR, uid),
    play: (roomId: number, qn?: number) => invoke<LivePlayInfo>(IPC.LIVE_PLAY, roomId, qn),
    danmuStart: (roomId: number) => invoke<boolean>(IPC.LIVE_DANMU_START, roomId),
    danmuStop: (roomId: number) => invoke<boolean>(IPC.LIVE_DANMU_STOP, roomId),
    emotes: (roomId?: number) => invoke<EmoteMap>(IPC.LIVE_EMOTES, roomId ?? 0),
    /** 发送直播弹幕 */
    sendDanmaku: (params: { roomId: number; text: string; color?: number }) =>
      invoke<void>(IPC.LIVE_SEND_DANMAKU, params),
    /** 直播观看历史 */
    history: {
      add: (item: Omit<LiveHistoryItem, 'viewAt'>) =>
        invoke<LiveHistoryItem[]>(IPC.LIVE_HISTORY_ADD, item),
      list: () => invoke<LiveHistoryItem[]>(IPC.LIVE_HISTORY_LIST),
      clear: () => invoke<LiveHistoryItem[]>(IPC.LIVE_HISTORY_CLEAR)
    },
    /** 获取直播 AI 字幕（官方不提供时 supported=false） */
    subtitle: (roomId: number) => invoke<LiveSubtitleResult>(IPC.LIVE_SUBTITLE, roomId),
    onDanmu: (cb: (p: { roomId: number; msg: LiveDanmuMsg }) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, p: { roomId: number; msg: LiveDanmuMsg }): void => cb(p)
      ipcRenderer.on(IPC.LIVE_DANMU_MSG, h)
      return (): void => {
        ipcRenderer.removeListener(IPC.LIVE_DANMU_MSG, h)
      }
    },
    onStats: (cb: (p: { roomId: number; stats: LiveRoomStats }) => void): (() => void) => {
      const h = (_e: Electron.IpcRendererEvent, p: { roomId: number; stats: LiveRoomStats }): void =>
        cb(p)
      ipcRenderer.on(IPC.LIVE_DANMU_STATS, h)
      return (): void => {
        ipcRenderer.removeListener(IPC.LIVE_DANMU_STATS, h)
      }
    },
    onStatus: (
      cb: (p: { roomId: number; state: string; detail?: string }) => void
    ): (() => void) => {
      const h = (
        _e: Electron.IpcRendererEvent,
        p: { roomId: number; state: string; detail?: string }
      ): void => cb(p)
      ipcRenderer.on(IPC.LIVE_DANMU_STATUS, h)
      return (): void => {
        ipcRenderer.removeListener(IPC.LIVE_DANMU_STATUS, h)
      }
    }
  },

  // ---------- 插件 ----------
  plugins: {
    /* ---------- 插件市场 ---------- */
    /** 列出所有仓库（内置 + 自定义） */
    repos: () => invoke<MarketRepo[]>(IPC.MARKET_REPOS),
    /** 添加自定义仓库 */
    addRepo: (input: string) =>
      invoke<{ ok: boolean; error?: string; repos: MarketRepo[] }>(IPC.MARKET_ADD_REPO, input),
    /** 移除自定义仓库 */
    removeRepo: (repo: string) =>
      invoke<{ ok: boolean; error?: string; repos: MarketRepo[] }>(IPC.MARKET_REMOVE_REPO, repo),
    /** 拉取仓库的插件清单 */
    fetch: (repo: string) =>
      invoke<{ ok: boolean; error?: string; plugins: MarketPlugin[] }>(IPC.MARKET_FETCH, repo),
    /** 从仓库安装插件 */
    install: (repo: string, id: string) =>
      invoke<{ ok: boolean; error?: string; id?: string }>(IPC.MARKET_INSTALL, { repo, id }),
    list: () => invoke<PluginState[]>(IPC.PLUGIN_LIST),
    setEnabled: (id: string, enabled: boolean) =>
      invoke<boolean>(IPC.PLUGIN_SET_ENABLED, { id, enabled }),
    setSetting: (id: string, key: string, value: boolean | string | number) =>
      invoke<boolean>(IPC.PLUGIN_SET_SETTING, { id, key, value }),
    remove: (id: string) =>
      invoke<{ ok: boolean; error?: string }>(IPC.PLUGIN_REMOVE, id),
    import: () => invoke<{ ok: boolean; error?: string; id?: string }>(IPC.PLUGIN_IMPORT),
    openDir: () => invoke<boolean>(IPC.PLUGIN_OPEN_DIR),
    storageGet: (id: string, key: string) => invoke<unknown>(IPC.PLUGIN_STORAGE_GET, { id, key }),
    storageSet: (id: string, key: string, value: unknown) =>
      invoke<boolean>(IPC.PLUGIN_STORAGE_SET, { id, key, value }),
    storageRemove: (id: string, key: string) =>
      invoke<boolean>(IPC.PLUGIN_STORAGE_REMOVE, { id, key }),
    log: (id: string, args: unknown[]) => invoke<boolean>(IPC.PLUGIN_LOG, { id, args }),
    readSource: (id: string) => invoke<string>(IPC.PLUGIN_READ_SOURCE, id)
  },

  // ---------- 窗口 ----------
  window: {
    minimize: () => invoke<void>(IPC.WINDOW_MINIMIZE),
    maximize: () => invoke<boolean>(IPC.WINDOW_MAXIMIZE),
    close: () => invoke<void>(IPC.WINDOW_CLOSE),
    openExternal: (url: string) => invoke<boolean>(IPC.WINDOW_OPEN_EXTERNAL, url),
    /** 查询当前是否最大化（自绘标题栏初始化用） */
    isMaximized: () => invoke<boolean>(IPC.WINDOW_IS_MAXIMIZED),
    /** 订阅最大化状态变化（双击标题栏、Win+↑、贴边吸附都会触发） */
    onMaximizeChange: (cb: (maximized: boolean) => void) => {
      const handler = (_e: unknown, maximized: boolean): void => cb(maximized)
      ipcRenderer.on(IPC.WINDOW_MAXIMIZE_CHANGED, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_MAXIMIZE_CHANGED, handler)
    },
    setOverlay: (opts: { color: string; symbolColor: string }) =>
      invoke<boolean>(IPC.WINDOW_SET_OVERLAY, opts),
    /** 主进程请求弹出关闭确认弹窗 */
    onAskClose: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC.WINDOW_ASK_CLOSE, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_ASK_CLOSE, handler)
    },
    /** 回传关闭选择 */
    closeResult: (payload: { action: 'tray' | 'quit'; remember: boolean }) =>
      invoke<boolean>(IPC.WINDOW_CLOSE_RESULT, payload),
    /** 窗口被隐藏到托盘 → 暂停播放 */
    onHiddenPause: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC.WINDOW_HIDDEN_PAUSE, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_HIDDEN_PAUSE, handler)
    },
    /** 托盘菜单「暂停 / 继续播放」 */
    onTogglePlay: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC.WINDOW_TOGGLE_PLAY, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_TOGGLE_PLAY, handler)
    },
    /** 媒体键：下一集 */
    onMediaNext: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC.WINDOW_MEDIA_NEXT, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_MEDIA_NEXT, handler)
    },
    /** 媒体键：上一集 */
    onMediaPrev: (cb: () => void) => {
      const handler = (): void => cb()
      ipcRenderer.on(IPC.WINDOW_MEDIA_PREV, handler)
      return () => ipcRenderer.removeListener(IPC.WINDOW_MEDIA_PREV, handler)
    }
  },

  cache: {
    /** 查询缓存占用（字节）。拿不到时返回 0 */
    size: () => invoke<CacheSize>(IPC.APP_CACHE_SIZE),
    /** 清空缓存。**不会清 Cookie / localStorage，不会掉登录态** */
    clear: () => invoke<CacheSize>(IPC.APP_CACHE_CLEAR)
  },

  /** 本地播放进度（跨会话续播）。纯本地，不依赖登录。 */
  playProgress: {
    /** 读取续播位置；没有记录或已看完时返回 null */
    get: (p: { bvid: string; cid: number }) =>
      invoke<PlayProgress | null>(IPC.PLAY_PROGRESS_GET, p),
    /** 记录进度（内部防抖落盘，可以放心高频调用） */
    save: (p: { bvid: string; cid: number; position: number; duration: number }) =>
      invoke<boolean>(IPC.PLAY_PROGRESS_SAVE, p),
    /** 清除某视频的进度 */
    clear: (p: { bvid: string; cid: number }) =>
      invoke<boolean>(IPC.PLAY_PROGRESS_CLEAR, p)
  },

  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
}

export type BiliDesktopApi = typeof api

contextBridge.exposeInMainWorld('bili', api)
