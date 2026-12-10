/**
 * 主进程与渲染进程共享的类型定义
 */

/** B 站 API 通用响应包裹 */
export interface BiliResponse<T> {
  code: number
  message: string
  ttl?: number
  data: T
}

/** 登录用户信息 */
export interface UserInfo {
  mid: number
  uname: string
  face: string
  sign: string
  level: number
  isLogin: boolean
  /** VIP 状态 */
  vipStatus?: number
  /** 关注数 */
  following?: number
  /** 粉丝数 */
  follower?: number
}

/** 视频卡片（列表用） */
export interface VideoCard {
  aid: number
  bvid: string
  cid: number
  title: string
  cover: string
  duration: number
  pubdate: number
  owner: { mid: number; name: string; face?: string }
  stat: { view: number; danmaku: number; like?: number }
  desc?: string
  /** 分区 id（用于"屏蔽此分区"） */
  tid?: number
  /** 分区名称 */
  tname?: string
  /** 观看进度（秒），仅历史记录接口返回，用于显示「看到 01:23」与续播 */
  progress?: number
  /** 上次观看时间（秒级时间戳），仅历史记录接口返回 */
  viewAt?: number
}

/** 推荐流条目 */
export interface RecommendItem extends VideoCard {
  /** 推荐理由（如"热门"、"你的关注"） */
  rcmdReason?: string
}

/** 分页信息 */
export interface PageInfo {
  pageNum: number
  pageSize: number
  total: number
}

export interface Paged<T> {
  list: T[]
  page: PageInfo
  hasMore: boolean
}

/** 搜索结果 - 视频 */
export interface SearchVideo extends VideoCard {
  play: number
  /** 搜索接口返回的 HTML 高亮标题 */
  rawTitle: string
}

/** 搜索结果 - 用户 */
export interface SearchUser {
  mid: number
  uname: string
  usign: string
  upic: string
  level: number
  fans: number
  videos: number
  isLive: number
}

/** 视频分 P */
export interface VideoPage {
  cid: number
  page: number
  part: string
  duration: number
}

/** 视频详情 */
export interface VideoDetail {
  aid: number
  bvid: string
  cid: number
  title: string
  cover: string
  desc: string
  duration: number
  pubdate: number
  owner: { mid: number; name: string; face: string }
  stat: { view: number; danmaku: number; like: number; coin: number; favorite: number; share: number; reply: number }
  pages: VideoPage[]
  /** 分区 id 与名称（用于"屏蔽此分区"） */
  tid?: number
  tname?: string
  /** 合集信息（视频属于合集时存在） */
  season?: SeasonInfo | null
  /**
   * 充电专属视频标记。
   *
   * B 站「充电专属」视频只有给 UP 主充过电的粉丝才能观看。
   * 字段来源：/x/web-interface/view 的 is_upower_exclusive / is_upower_play
   * 以及 rights.arc_pay / rights.pay。
   */
  isUpowerExclusive?: boolean
  /** 当前用户是否已为该作者充电（已充电则可播放充电专属内容） */
  isUpowerPlay?: boolean
  /** 充电专属视频的预览时长（秒），0 表示无预览 */
  upowerPreview?: number
  /** 付费稿件标记（rights.arc_pay = 1 时表示需要付费/充电） */
  isPayVideo?: boolean
}

/** 播放流（DASH） */
export interface PlayInfo {
  /** 视频流列表 */
  videos: DashStream[]
  /** 音频流列表 */
  audios: DashStream[]
  /** Hi-Res 无损音频（FLAC），仅部分视频提供 */
  hiRes?: {
    baseUrl: string
    backupUrl: string[]
    bandwidth: number
    codecs: string
    sampleRate?: number
    channelCount?: number
  }
  /** 兜底 flv/mp4 直链 */
  durl?: { url: string; size: number; length: number }[]
  acceptQuality: number[]
  supportFormats: QualityFormat[]
  /**
   * 请求的目标画质（父级传下来的偏好），用于判断是否发生了降级。
   * 例如用户要 4K（120）但无大会员，接口只会给 720P，
   * 前端据此提示「该画质需要大会员」。
   */
  requestedQuality?: number
  /** 接口实际返回的画质 id */
  actualQuality?: number
}

/**
 * 画质选项。
 *
 * can_watch_qn_reason 是 B 站用来表示「这个画质你能不能看」的字段，
 * 实测取值：
 *   0 = 可以观看
 *   3 = 需要大会员（登录用户请求 4K/1080P60 时返回 3）
 * 其它非 0 值同样视为「无权限」，统一按需开通大会员提示。
 */
export interface QualityFormat {
  quality: number
  new_description: string
  /** 0=可看，3=需大会员，其它非 0 也视为无权限 */
  canWatchReason?: number
  /** 是否可观看（由 canWatchReason 推导，便于前端直接判断） */
  needVip?: boolean
}

export interface DashStream {
  id: number
  baseUrl: string
  backupUrl: string[]
  bandwidth: number
  codecs: string
  width?: number
  height?: number
  frameRate?: string
  mimeType?: string
  /** 音频流字段 */
  sampleRate?: string
  channelCount?: number
}

/** 弹幕 */
export interface DanmakuItem {
  /** 出现时间（秒） */
  time: number
  /** 1-3 滚动，4 底部，5 顶部 */
  mode: number
  /** 字号 18/25/36 */
  size: number
  color: number
  text: string
}

/** 二维码登录状态 */
export interface QrLoginState {
  url: string
  qrcodeKey: string
  status: 'pending' | 'scanned' | 'confirmed' | 'expired'
  message?: string
}

/** 下载任务 */
export interface DownloadTask {
  id: string
  title: string
  bvid: string
  cid: number
  quality: string
  /**
   * missing：任务记录还在，但磁盘上的文件已被删除（用户手动删了文件）。
   * 单独成一个状态，而不是直接移除记录 —— 让用户能看到「这里原本有个下载，
   * 文件没了」，可以手动清掉这条记录，而不是莫名其妙消失。
   */
  status: 'queued' | 'downloading' | 'merging' | 'done' | 'error' | 'missing'
  progress: number
  receivedBytes: number
  totalBytes: number
  speed: number
  filePath?: string
  error?: string
}

/** 收藏夹 */
export interface FavFolder {
  id: number
  fid: number
  mid: number
  title: string
  media_count: number
  cover?: string
  /**
   * 0 公开 / 1 私密。
   *
   * 注意：B 站接口**不返回** privacy 字段，只返回 attr 位掩码。
   * 服务端已把 attr 的 bit0 解析成 privacy，此处为派生值，不要直接读原始响应。
   * 详见 main/bili/user.ts 的 parseFavPrivacy()。
   */
  privacy?: number
  /** 原始 attr 位掩码（bit0 = 私密），保留用于调试与精确回写 */
  attr?: number
}

/** 屏蔽项 */
export interface BlockedTag {
  id: string
  name: string
}

export interface BlockedMid {
  mid: number
  name: string
}

export interface HiddenVideo {
  bvid: string
  title: string
  /** 隐藏时间戳 */
  at: number
}

/**
 * 视频缩略图雪碧图。
 *
 * 关于 B 站这个接口的坑（实测 BV1SkCczyE6z，105 秒视频）：
 *   img_x_len=10, img_y_len=10  →  雪碧图是 10×10 = 100 格
 *   index = [0,0,5,10,15,...,94,99,104]  →  22 项
 *   但逐格测量亮度后发现：只有前 20 格有画面，第 20 格往后全是纯黑
 *
 * 也就是说 index 数组比实际有效格子多，而且开头还有重复项。
 * 所以不能用 `index.length` 当格子总数，也不能用 `index[1]-index[0]`
 * 算间隔（那样会得到 0，被 Math.max(1, ...) 兜成 1 秒，导致把秒数
 * 直接当成格子序号 —— 悬停 22 秒就去取第 22 格，而那格是黑的）。
 *
 * 正确做法：把 index 原样传过来，前端用「格子序号 → 时间点」查表。
 */
export interface VideoShot {
  /** 雪碧图分片地址 */
  images: string[]
  /** 横向 / 纵向切片数 */
  xLen: number
  yLen: number
  /** 单片宽高 */
  xSize: number
  ySize: number
  /**
   * 第 i 个格子对应的时间点（秒）。
   * 长度即「有效格子数」—— 超出这个长度的格子没有画面，不要用。
   */
  times: number[]
}

/* ========================= 直播 ========================= */

/** 直播分区（一级 + 二级） */
export interface LiveArea {
  id: number
  name: string
  pic: string
  subs: { id: number; name: string; parentId: number }[]
}

/** 直播间（列表项） */
export interface LiveRoom {
  roomId: number
  uid: number
  title: string
  uname: string
  face: string
  cover: string
  online: number
  areaName: string
  areaId: number
  /** 「xx人看过」之类的文案 */
  watched: string
}

/** 直播播放地址 */
export interface LivePlayInfo {
  url: string
  /** hls = m3u8（用 hls.js），flv = 原生 video */
  type: 'hls' | 'flv'
  quality: string
  qualityDesc: { qn: number; desc: string }[]
  codec: string
  liveStatus: number
}

/** 弹幕服务器配置 */
export interface LiveDanmuConf {
  token: string
  hosts: { host: string; wssPort: number; wsPort: number }[]
}

/** 直播弹幕消息（主进程解析后推给渲染进程的统一结构） */
export interface LiveDanmuMsg {
  /** 消息类型 */
  type: 'danmaku' | 'gift' | 'superchat' | 'enter' | 'like' | 'guard' | 'notice'
  /** 用户昵称 */
  uname: string
  /** 用户头像（部分消息带） */
  face?: string
  /** 用户 mid */
  uid?: number
  /** 文本内容（弹幕内容 / 礼物描述 / SC 内容） */
  text: string
  /** 弹幕颜色（十进制 RGB） */
  color?: number
  /** 粉丝勋章名 + 等级 */
  medalName?: string
  medalLevel?: number
  /** 是否房管 / 舰长等身份标记 */
  isAdmin?: boolean
  isVip?: boolean
  /** 礼物数量 / 价格 */
  giftCount?: number
  giftPrice?: number
  /** SC 金额（元） */
  scPrice?: number
  /** 舰长等级 1=总督 2=提督 3=舰长 */
  guardLevel?: number
  /** 时间戳 */
  ts: number
  /**
   * 全区广播（NOTICE_MSG）的子类型。
   * 这类消息是 B 站全站级别的公告，不是本房间的普通弹幕，需要区分展示：
   *  - gift    送礼广播（「投喂 1 个浪漫城堡」）
   *  - guard   上舰广播
   *  - activity 活动/运营公告
   *  - other   其它
   */
  noticeKind?: 'gift' | 'guard' | 'activity' | 'other'
  /** 广播来源房间号（「点击前往TA的房间」要跳的房间） */
  noticeRoomId?: number
  /** 广播来源主播昵称 */
  noticeAnchor?: string
}

/** 表情映射表：弹幕文本标记（如「[狗头]」）→ 官方表情图片 URL */
export type EmoteMap = Record<string, string>

/** 直播间统计信息 */
export interface LiveRoomStats {
  /** 在线人气值 */
  online: number
  /** 看过人数 */
  watched: number
  /** 点赞数 */
  liked: number
}

/** 应用设置 */
export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  downloadDir: string
  /** 默认清晰度偏好 80=1080P 64=720P 32=480P */
  preferQuality: number
  danmakuEnabled: boolean
  danmakuOpacity: number
  /** 自定义 ffmpeg 路径（留空则自动探测） */
  ffmpegPath?: string
  /** 屏蔽的分区 */
  blockedTids?: BlockedTag[]
  /** 屏蔽的关键词/标签 */
  blockedKeywords?: string[]
  /** 屏蔽的 UP 主 */
  blockedMids?: BlockedMid[]
  /** 不感兴趣（隐藏）的视频 */
  hiddenVideos?: HiddenVideo[]
  /** 进度条悬停是否显示缩略图 */
  showProgressThumbnail?: boolean
  /** 弹幕显示区域：0.25~1（屏高比例） */
  danmakuArea?: number
  /** 弹幕字号缩放 */
  danmakuFontScale?: number
  /** 弹幕速度倍率 */
  danmakuSpeed?: number
  /** 侧边栏仅显示图标 */
  sidebarCollapsed?: boolean
  /** 优先使用 Hi-Res 无损音轨（仅部分视频支持） */
  hiResAudio?: boolean
  /** 关闭窗口时的行为：ask 每次询问 / tray 最小化到托盘 / quit 直接退出 */
  closeAction?: 'ask' | 'tray' | 'quit'
  /**
   * 默认播放倍速。
   *
   * 之前倍速只存在 Player 组件内的 state，换视频/换集就会重置成 1x
   * （Video 页用 key={bvid_cid} 重建 Player）。用户把倍速调到 1.5x
   * 追剧时，每集都要重调一次，是长期使用中最容易被反复感知的摩擦点。
   */
  defaultRate?: number
  /**
   * 默认音量（0~1）。
   *
   * 同 defaultRate，原来每个新视频都回到 0.8，需要重新调。
   */
  defaultVolume?: number
  /** 是否静音（记住上次的静音状态） */
  defaultMuted?: boolean
  /** 播完是否自动连播下一集 */
  autoNextEpisode?: boolean
}

/** 播放器启动参数 */
export interface PlayRequest {
  bvid: string
  cid?: number
  aid?: number
}

/* ==================== 评论区 ==================== */

export interface CommentMember {
  mid: number
  name: string
  face: string
  level: number
  /** 是否为该视频 UP 主 */
  isUp: boolean
}

export interface CommentItem {
  rpid: number
  oid: number
  mid: number
  /** 根评论 rpid（自身为根时为 0） */
  root: number
  parent: number
  /** 二级评论总数 */
  count: number
  like: number
  /** 0 未赞 / 1 已赞 / 2 已踩 */
  action: number
  ctime: number
  content: string
  member: CommentMember
  /** 评论附带的图片 */
  pictures?: string[]
  /** 楼中楼预览 */
  replies?: CommentItem[]
}

export interface CommentPage {
  list: CommentItem[]
  total: number
  page: number
  hasMore: boolean
}

/** 评论参数：oid 可能是视频 aid 或动态 id（19 位，超过 Number 安全范围，需字符串） */
export interface CommentQuery {
  aid: number
  /** 动态评论区使用字符串 id，避免精度丢失 */
  oidStr?: string
  page?: number
  sort?: number
  upperMid?: number
  type?: number
}

/* ==================== 三连状态 ==================== */

export interface VideoRelation {
  like: boolean
  coin: boolean
  coinCount: number
  favorite: boolean
}

/* ==================== 字幕 ==================== */

export interface SubtitleTrack {
  id: string
  /** 语言代码，如 zh-Hans / ai-zh */
  lan: string
  /** 语言显示名，如 "中文（自动生成）" */
  lanDoc: string
  url: string
  /** 是否为 AI 生成字幕 */
  isAI: boolean
}

export interface SubtitleCue {
  from: number
  to: number
  content: string
}

/* ==================== UP 主空间 ==================== */

export interface UpSpace {
  mid: number
  name: string
  face: string
  sign: string
  fans: number
  following: number
  archives: number
  level: number
}

/* ==================== 消息 ==================== */

export interface MsgUser {
  mid: number
  name: string
  face: string
}

/** 回复我的 */
export interface ReplyMsg {
  id: number
  user: MsgUser
  content: string
  ctime: number
  title: string
  sourceContent: string
  /** 评论/动态的 oid */
  oid: number
  /** 目标评论 id（用于定位） */
  targetId?: number
  businessId: number
  uri: string
}

/** @我的 */
export interface AtMsg {
  id: number
  user: MsgUser
  content: string
  ctime: number
  title: string
  oid: number
  targetId?: number
  businessId: number
  uri: string
}

/** 收到的赞 */
export interface LikeMsg {
  id: number
  users: MsgUser[]
  count: number
  ctime: number
  title: string
  sourceContent: string
  oid: number
  targetId?: number
  businessId: number
  uri: string
}

/** 私信会话 */
export interface MsgSession {
  talkerId: number
  name: string
  face: string
  lastText: string
  lastTs: number
  unread: number
  /** 会话原始时间戳（微秒），用于翻页游标 end_ts */
  sessionTs?: number
}

/** 单条私信 */
export interface MsgItem {
  id: string
  text: string
  ctime: number
  isSelf: boolean
  senderMid: number
  seqno?: number
}

/** 未读数 */
export interface MsgUnread {
  reply: number
  at: number
  like: number
  sys: number
  /** 私信未读（接口字段 chat） */
  chat: number
}

/* ==================== 合集 ==================== */

export interface SeasonEpisode {
  id: number
  aid: number
  bvid: string
  cid: number
  title: string
  cover: string
  duration: number
  pages: VideoPage[]
}

export interface SeasonInfo {
  id: number
  title: string
  cover: string
  epCount: number
  episodes: SeasonEpisode[]
}

/* ==================== 关注 / 动态 ==================== */

export interface FollowUser {
  mid: number
  name: string
  face: string
  sign: string
  /** 认证信息（如「知名UP主」） */
  official?: string
  /** 是否大会员 */
  vip?: boolean
  /** 关注时间（秒） */
  mtime?: number
}

export interface DynamicItem {
  id: string
  /** 评论区的 oid（动态评论需用它，通常与 id 不同） */
  commentOid?: string
  /** 评论区类型（动态通常为 11 / 17） */
  commentType?: number
  /** 动态类型：视频 / 图文 / 转发 / 文字 */
  kind: 'video' | 'image' | 'forward' | 'word'
  author: { mid: number; name: string; face: string }
  pubTime: number
  text: string
  images: string[]
  video?: {
    bvid: string
    aid: number
    title: string
    cover: string
    duration: string
    play: number
    danmaku: number
  }
  stat: {
    comment: number
    forward: number
    like: number
    /** 当前登录用户是否已点赞（未登录恒为 false） */
    liked?: boolean
  }
}

export interface FollowState {
  following: boolean
  attribute: number
  follower?: number
}

/* ============================================================
 * 自动更新
 * ============================================================ */

/** 更新状态机 */
export type UpdateStatus =
  | 'idle' // 无更新 / 未知
  | 'checking' // 检查中
  | 'available' // 有新版本，等待用户确认下载
  | 'downloading' // 下载中
  | 'downloaded' // 下载完成，等待重启安装
  | 'error' // 出错
  | 'unsupported' // 开发模式 / 不支持更新的平台

export interface UpdateState {
  status: UpdateStatus
  /** 当前版本 */
  currentVersion: string
  /** 新版本号（status 为 available/downloading/downloaded 时有值） */
  version?: string
  /** 下载进度百分比 0~100 */
  percent?: number
  /** 已下载字节数 */
  transferred?: number
  /** 总字节数 */
  total?: number
  /** 下载速度（字节/秒） */
  bytesPerSecond?: number
  /** 更新说明（Release Notes，可能是 markdown） */
  releaseNotes?: string
  /** 给用户看的一句话提示 */
  message?: string
}
/** 直播观看历史条目（本地记录，与视频历史合并展示） */
export interface LiveHistoryItem {
  roomId: number
  uid: number
  uname: string
  face: string
  title: string
  cover: string
  areaName: string
  /** 最后观看时间（秒级时间戳） */
  viewAt: number
}
/** 直播 AI 字幕：一条字幕 */
export interface LiveSubtitleCue {
  from: number
  to: number
  text: string
  translated?: boolean
}

/** 直播 AI 字幕：获取结果 */
export interface LiveSubtitleResult {
  /** 官方是否提供该房间的字幕 */
  supported: boolean
  lang?: string
  langDoc?: string
  cues: LiveSubtitleCue[]
  /** 不支持时的原因（给用户看） */
  reason?: string
}
/** 直播搜索结果 */
export interface SearchLive {
  /** 直播间号 */
  roomId: number
  /** 短号（0 表示没有） */
  shortId: number
  /** 主播 mid */
  uid: number
  /** 主播昵称 */
  uname: string
  /** 主播头像 */
  face: string
  /** 直播间标题 */
  title: string
  /** 封面（直播关键帧） */
  cover: string
  /** 分区名 */
  cateName: string
  /** 人气值 */
  online: number
  /** 关注数 */
  attentions: number
  /** 1 = 直播中，2 = 未开播 */
  liveStatus: number
}

/** 缓存占用（字节） */
export interface CacheSize {
  /** 网页/图片缓存（Chromium HTTP cache） */
  web: number
  /** 合计 */
  total: number
}

/** 本地播放进度（跨会话续播） */
export interface PlayProgress {
  /** 视频 bvid */
  bvid: string
  /** 分P 的 cid */
  cid: number
  /** 上次播放位置（秒） */
  position: number
  /** 视频总时长（秒） */
  duration: number
  /** 最后更新时间（毫秒时间戳） */
  updatedAt: number
}

/** ffmpeg 可用性诊断结果（设置页展示用） */
export interface FfmpegStatus {
  /** 是否真的能执行 */
  available: boolean
  /** 实际使用的可执行路径 */
  path: string | null
  /** 来源：bundled = 安装包内置，custom = 用户指定，path = 系统 PATH */
  source: 'bundled' | 'custom' | 'path' | 'none'
  /** ffmpeg 版本号（可用时） */
  version?: string
}
