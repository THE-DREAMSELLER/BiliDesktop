/**
 * IPC 通道名称集中定义，主进程与 preload 共用，避免字符串拼写错误。
 */
export const IPC = {
  // ---- 登录 ----
  LOGIN_QR_CREATE: 'login:qr-create',
  LOGIN_QR_POLL: 'login:qr-poll',
  LOGIN_COOKIE_SET: 'login:cookie-set',
  LOGIN_LOGOUT: 'login:logout',
  LOGIN_NAV_GET: 'login:nav',
  LOGIN_CAPTCHA: 'login:captcha',
  LOGIN_SMS_SEND: 'login:sms-send',
  LOGIN_SMS_LOGIN: 'login:sms-login',
  /** 打开 B 站官方登录窗口（绕开极验兼容问题） */
  LOGIN_WEB_WINDOW: 'login:web-window',
  LOGIN_EVENT: 'login:event',

  // ---- 内容 ----
  VIDEO_REGION: 'video:region',
  VIDEO_RECOMMEND: 'video:recommend',
  VIDEO_POPULAR: 'video:popular',
  VIDEO_SEARCH: 'video:search',
  /** 搜索联想词（输入时实时提示） */
  SEARCH_SUGGEST: 'search:suggest',
  /** 搜索热词 */
  SEARCH_HOTWORDS: 'search:hotwords',
  VIDEO_DETAIL: 'video:detail',
  VIDEO_PLAYURL: 'video:playurl',
  VIDEO_DANMAKU: 'video:danmaku',
  VIDEO_TAGS: 'video:tags',
  VIDEO_RELATED: 'video:related',
  VIDEO_SHOT: 'video:shot',
  /** 充电：查询 B 币余额 */
  CHARGE_BALANCE: 'charge:balance',
  /** 充电：B 币充电 */
  CHARGE_PAY: 'charge:pay',
  /** 充电：查询充电关系（是否已包月） */
  CHARGE_RELATION: 'charge:relation',
  /** 更新：检查新版本 */
  UPDATE_CHECK: 'update:check',
  /** 更新：开始下载 */
  UPDATE_DOWNLOAD: 'update:download',
  /** 更新：退出并安装 */
  UPDATE_INSTALL: 'update:install',
  /** 更新：查询当前状态 */
  UPDATE_STATE: 'update:state-get',
  /** 主进程 → 渲染进程：更新状态推送 */
  UPDATE_STATE_PUSH: 'update:state',
  DANMAKU_SEND: 'danmaku:send',

  // ---- 评论区 ----
  COMMENT_LIST: 'comment:list',
  COMMENT_REPLIES: 'comment:replies',
  COMMENT_ADD: 'comment:add',
  COMMENT_LIKE: 'comment:like',

  // ---- 三连 ----
  VIDEO_RELATION: 'video:relation',
  VIDEO_LIKE: 'video:like',
  VIDEO_COIN: 'video:coin',
  VIDEO_FAV: 'video:fav',
  VIDEO_TRIPLE: 'video:triple',

  // ---- 字幕 ----
  SUBTITLE_LIST: 'subtitle:list',
  SUBTITLE_BODY: 'subtitle:body',

  // ---- UP 主空间 ----
  UP_INFO: 'up:info',
  UP_VIDEOS: 'up:videos',

  // ---- 关注 ----
  FOLLOW_STATE: 'follow:state',
  FOLLOW_SET: 'follow:set',
  FOLLOWINGS: 'follow:list',
  /** 粉丝列表 */
  FOLLOWERS: 'follow:followers',
  /** 批量关注 / 取关 */
  FOLLOW_BATCH: 'follow:batch',
  /** 批量移除粉丝 */
  FANS_REMOVE: 'follow:fans-remove',

  // ---- 动态 ----
  DYNAMIC_FEED: 'dynamic:feed',
  DYNAMIC_SPACE: 'dynamic:space',
  DYNAMIC_DETAIL: 'dynamic:detail',
  DYNAMIC_LIKE: 'dynamic:like',

  // ---- 消息 ----
  MSG_UNREAD: 'msg:unread',
  MSG_REPLY: 'msg:reply',
  MSG_AT: 'msg:at',
  MSG_LIKE: 'msg:like',
  MSG_SESSIONS: 'msg:sessions',
  MSG_HISTORY: 'msg:history',
  MSG_SEND: 'msg:send',

  // ---- 用户数据 ----
  USER_FAVLIST: 'user:favlist',
  USER_FAV_CONTENT: 'user:fav-content',
  USER_FAV_CREATE: 'user:fav-create',
  USER_FAV_EDIT: 'user:fav-edit',
  USER_HISTORY: 'user:history',
  USER_HISTORY_REPORT: 'user:history-report',
  USER_TOVIEW: 'user:toview',
  USER_TOVIEW_ADD: 'user:toview-add',
  USER_TOVIEW_DEL: 'user:toview-del',

  // ---- 下载 ----
  DOWNLOAD_START: 'download:start',
  DOWNLOAD_PROGRESS: 'download:progress',
  DOWNLOAD_CANCEL: 'download:cancel',
  DOWNLOAD_OPEN_DIR: 'download:open-dir',
  DOWNLOAD_LIST: 'download:list',
  DOWNLOAD_REMOVE: 'download:remove',
  DOWNLOAD_CLEAR_FINISHED: 'download:clear-finished',
  DOWNLOAD_FFMPEG_STATUS: 'download:ffmpeg-status',

  // ---- 设置 ----
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  SETTINGS_PICK_DIR: 'settings:pick-dir',

  // ---- 直播 ----
  LIVE_AREAS: 'live:areas',
  LIVE_RECOMMEND: 'live:recommend',
  LIVE_BY_AREA: 'live:by-area',
  LIVE_ROOM_INFO: 'live:room-info',
  LIVE_ANCHOR: 'live:anchor',
  LIVE_PLAY: 'live:play',
  LIVE_DANMU_START: 'live:danmu-start',
  LIVE_DANMU_STOP: 'live:danmu-stop',
  LIVE_EMOTES: 'live:emotes',
  /** 发送直播弹幕 */
  LIVE_SEND_DANMAKU: 'live:send-danmaku',
  /** 直播历史：记录 */
  LIVE_HISTORY_ADD: 'live-history:add',
  /** 直播历史：读取 */
  LIVE_HISTORY_LIST: 'live-history:list',
  /** 直播历史：清空 */
  LIVE_HISTORY_CLEAR: 'live-history:clear',
  /** 直播 AI 字幕：获取 */
  LIVE_SUBTITLE: 'live:subtitle',
  /** 主进程 → 渲染进程：弹幕消息 */
  LIVE_DANMU_MSG: 'live:danmu-msg',
  /** 主进程 → 渲染进程：在线人数等统计 */
  LIVE_DANMU_STATS: 'live:danmu-stats',
  /** 主进程 → 渲染进程：连接状态 */
  LIVE_DANMU_STATUS: 'live:danmu-status',

  // ---- 插件 ----
  PLUGIN_LIST: 'plugin:list',
  PLUGIN_SET_ENABLED: 'plugin:set-enabled',
  PLUGIN_SET_SETTING: 'plugin:set-setting',
  PLUGIN_REMOVE: 'plugin:remove',
  PLUGIN_IMPORT: 'plugin:import',
  PLUGIN_OPEN_DIR: 'plugin:open-dir',
  PLUGIN_STORAGE_GET: 'plugin:storage-get',
  PLUGIN_STORAGE_SET: 'plugin:storage-set',
  PLUGIN_STORAGE_REMOVE: 'plugin:storage-remove',
  PLUGIN_LOG: 'plugin:log',
  PLUGIN_READ_SOURCE: 'plugin:read-source',
  /** 插件市场：列出仓库 */
  MARKET_REPOS: 'market:repos',
  /** 插件市场：添加仓库 */
  MARKET_ADD_REPO: 'market:add-repo',
  /** 插件市场：移除仓库 */
  MARKET_REMOVE_REPO: 'market:remove-repo',
  /** 插件市场：拉取某仓库的插件列表 */
  MARKET_FETCH: 'market:fetch',
  /** 插件市场：安装插件 */
  MARKET_INSTALL: 'market:install',

  // ---- 窗口 ----
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_OPEN_EXTERNAL: 'window:open-external',
  /** 查询当前是否最大化（自绘标题栏切换图标用） */
  WINDOW_IS_MAXIMIZED: 'window:is-maximized',
  /** 主进程推送：窗口最大化状态变化（双击标题栏、Win+↑ 等也会触发） */
  WINDOW_MAXIMIZE_CHANGED: 'window:maximize-changed',
  /** 按当前主题同步标题栏控制按钮的颜色（自绘后仅保留兼容，不再使用原生 overlay） */
  WINDOW_SET_OVERLAY: 'window:set-overlay',
  /** 主进程在关闭窗口时请求渲染进程弹出「关闭确认」弹窗 */
  WINDOW_ASK_CLOSE: 'window:ask-close',
  /** 渲染进程回传用户的选择 */
  WINDOW_CLOSE_RESULT: 'window:close-result',
  /** 主进程通知渲染进程：窗口已隐藏到托盘，请暂停播放 */
  WINDOW_HIDDEN_PAUSE: 'window:hidden-pause',
  /** 托盘菜单 / 媒体键：暂停 / 继续播放 */
  WINDOW_TOGGLE_PLAY: 'window:toggle-play',
  /** 媒体键：下一集 */
  WINDOW_MEDIA_NEXT: 'window:media-next',
  /** 媒体键：上一集 */
  WINDOW_MEDIA_PREV: 'window:media-prev',
  /** 查询缓存占用（字节）：图片缓存、HTTP 缓存等 */
  APP_CACHE_SIZE: 'app:cache-size',
  /** 清空缓存 */
  APP_CACHE_CLEAR: 'app:cache-clear',
  /** 读取本地播放进度（跨会话续播） */
  PLAY_PROGRESS_GET: 'play:progress-get',
  /** 记录本地播放进度 */
  PLAY_PROGRESS_SAVE: 'play:progress-save',
  /** 清除某视频的本地播放进度 */
  PLAY_PROGRESS_CLEAR: 'play:progress-clear'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
