/**
 * B 站视频分区配置（tid 依据官方分区表）。
 *
 * 说明：早期版本混用了 tid_v2（如 1005），会导致接口 -400 或串区，
 * 这里统一使用标准 tid（tid_v2 仅在部分新接口使用）。
 */

export interface SubRegion {
  id: number
  name: string
}

export interface RegionGroup {
  id: string
  name: string
  icon: string
  /** 一级分区 tid */
  tid: number
  subs: SubRegion[]
}

export const REGIONS: RegionGroup[] = [
  {
    id: 'douga', name: '动画', icon: '🎬', tid: 1,
    subs: [
      { id: 24, name: 'MAD·AMV' },
      { id: 25, name: 'MMD·3D' },
      { id: 27, name: '综合' },
      { id: 47, name: '短片·手书·配音' },
      { id: 210, name: '手办·模玩' },
      { id: 86, name: '特摄' }
    ]
  },
  {
    id: 'anime', name: '番剧', icon: '📺', tid: 13,
    subs: [
      { id: 33, name: '连载动画' },
      { id: 32, name: '完结动画' },
      { id: 51, name: '资讯' }
    ]
  },
  {
    id: 'guochuang', name: '国创', icon: '🐉', tid: 167,
    subs: [
      { id: 168, name: '国产原创' },
      { id: 170, name: '动态漫' },
      { id: 153, name: '国产动画' }
    ]
  },
  {
    id: 'music', name: '音乐', icon: '🎵', tid: 3,
    subs: [
      { id: 28, name: '原创音乐' },
      { id: 30, name: 'VOCALOID·UTAU' },
      { id: 31, name: '翻唱' },
      { id: 29, name: '音乐现场' },
      { id: 59, name: '演奏' }
    ]
  },
  {
    id: 'dance', name: '舞蹈', icon: '💃', tid: 129,
    subs: [
      { id: 20, name: '宅舞' },
      { id: 154, name: '街舞' },
      { id: 156, name: '明星舞蹈' },
      { id: 198, name: '手势·网红舞' }
    ]
  },
  {
    id: 'game', name: '游戏', icon: '🎮', tid: 4,
    subs: [
      { id: 17, name: '单机游戏' },
      { id: 65, name: '网络游戏' },
      { id: 172, name: '手机游戏' },
      { id: 171, name: '电子竞技' },
      { id: 136, name: '音游' },
      { id: 173, name: '桌游棋牌' }
    ]
  },
  {
    id: 'knowledge', name: '知识', icon: '📚', tid: 36,
    subs: [
      { id: 201, name: '科学科普' },
      { id: 124, name: '社科·法律' },
      { id: 228, name: '人文历史' },
      { id: 207, name: '财经商业' },
      { id: 208, name: '校园学习' },
      { id: 209, name: '职业职场' }
    ]
  },
  {
    id: 'tech', name: '科技', icon: '💻', tid: 188,
    subs: [
      { id: 95, name: '数码' },
      { id: 230, name: '软件应用' },
      { id: 231, name: '计算机技术' },
      { id: 232, name: '工业·工程·机械' },
      { id: 233, name: '极客DIY' }
    ]
  },
  {
    id: 'life', name: '生活', icon: '🌱', tid: 160,
    subs: [
      { id: 21, name: '日常' },
      { id: 138, name: '搞笑' },
      { id: 239, name: '家居房产' },
      { id: 161, name: '手工' },
      { id: 162, name: '绘画' }
    ]
  },
  {
    id: 'food', name: '美食', icon: '🍜', tid: 211,
    subs: [
      { id: 76, name: '美食制作' },
      { id: 212, name: '美食侦探' },
      { id: 213, name: '美食测评' },
      { id: 214, name: '田园美食' },
      { id: 215, name: '美食记录' }
    ]
  },
  {
    id: 'animal', name: '动物圈', icon: '🐱', tid: 217,
    subs: [
      { id: 218, name: '喵星人' },
      { id: 219, name: '汪星人' },
      { id: 75, name: '动物综合' }
    ]
  },
  {
    id: 'movie', name: '影视', icon: '🎞️', tid: 181,
    subs: [
      { id: 85, name: '短片' },
      { id: 182, name: '影视杂谈' },
      { id: 183, name: '影视剪辑' },
      { id: 184, name: '预告·资讯' }
    ]
  }
]

/** 一级分区 tid 集合 */
export const TOP_TIDS = new Set<number>(REGIONS.map((r) => r.tid))

/** tid -> 分区名（一级 + 二级） */
export const TID_NAME: Map<number, string> = (() => {
  const m = new Map<number, string>()
  for (const r of REGIONS) {
    m.set(r.tid, r.name)
    for (const s of r.subs) m.set(s.id, s.name)
  }
  // 一些常见但未列入侧栏的分区
  const extra: [number, string][] = [
    [5, '娱乐'], [119, '鬼畜'], [155, '时尚'], [177, '纪录片'], [11, '电视剧'], [23, '电影'],
    [234, '运动'], [223, '汽车'], [71, '综艺'], [137, '明星'],
    [193, 'MV'], [194, '电音'], [244, '音乐教学'],
    [26, '音MAD'], [122, '野生技能协会'], [229, '设计·创意'],
    [184, '预告·资讯'], [239, '家居房产'], [240, '摩托车'], [176, '汽车生活'],
    [224, '汽车文化'], [225, '汽车极客'], [226, '智能出行'], [227, '购车攻略'],
    [235, '篮球·足球'], [164, '健身'], [236, '竞技体育'], [237, '运动文化'], [238, '运动综合'],
    [218, '喵星人'], [219, '汪星人'], [75, '动物综合'],
    [232, '工业·工程·机械'], [233, '极客DIY'], [209, '职业职场'],
    [169, '布袋戏'], [195, '国创资讯'], [170, '动态漫·广播剧']
  ]
  for (const [tid, name] of extra) if (!m.has(tid)) m.set(tid, name)
  return m
})()

/** 查询分区名称（未知返回 undefined，调用方可再走接口反查） */
export function getTidName(tid?: number): string | undefined {
  if (tid == null) return undefined
  return TID_NAME.get(tid)
}
