/**
 * B 站接口错误码 → 用户可读提示。
 *
 * 为什么需要：B 站对「稿件不可用」有一整套细分错误码，但接口返回的
 * message 往往很含糊（「请求错误」「啥都木有」），或者干脆是空字符串。
 * 用户看到统一的提示根本分不清是「视频被删了」「还在审核」还是
 * 「UP 主设成私密了」，也就不知道该不该等、该不该找别的入口。
 *
 * 错误码来源（x/web-interface/view 接口）：
 *   -400   请求错误（bvid 格式不对）
 *   -403   权限不足
 *   -404   无视频（稿件已删除或从未存在）
 *   62002  稿件不可见（已下架/被锁定）
 *   62004  稿件审核中
 *   62012  仅 UP 主自己可见（私密）
 *
 * 另外补充了稿件管理接口（127xxx/123xxx）的错误码，这些在
 * 「我的投稿」等场景会用到。
 */

/** 视频不可用的分类 */
export type VideoErrorKind =
  | 'deleted' // 已删除 / 不存在
  | 'takedown' // 已下架 / 不可见
  | 'reviewing' // 审核中
  | 'private' // 仅自己可见
  | 'permission' // 权限不足（会员/充电专属等）
  | 'invalid' // BV 号格式错误
  | 'network' // 网络问题
  | 'unknown'

export interface VideoErrorInfo {
  kind: VideoErrorKind
  /** 给用户看的标题（简短） */
  title: string
  /** 详细说明（解释原因 + 建议） */
  desc: string
  /** 图标 */
  icon: string
  /** 是否值得重试（网络问题才值得） */
  retryable: boolean
}

/**
 * 错误码映射表。
 *
 * 注意 62002 的措辞：官方定义是「稿件不可见」，实际涵盖
 * 「UP 主删了但缓存还在」「被下架」「被锁定」等多种情况，
 * 所以提示语要写成「已被删除或下架」，不要武断地说「已删除」。
 */
const CODE_MAP: Record<number, Omit<VideoErrorInfo, 'kind'> & { kind: VideoErrorKind }> = {
  [-404]: {
    kind: 'deleted',
    title: '视频不存在',
    desc: '这个稿件可能已被 UP 主删除，或者从未存在过。检查一下 BV 号有没有输错？',
    icon: '🗑️',
    retryable: false
  },
  [-403]: {
    kind: 'permission',
    title: '无权访问',
    desc: '这个视频有访问限制（可能是充电专属、会员专享，或需要登录）。',
    icon: '🔒',
    retryable: false
  },
  [-400]: {
    kind: 'invalid',
    title: 'BV 号无效',
    desc: '视频地址格式不对，请检查链接是否完整。',
    icon: '❓',
    retryable: false
  },
  62002: {
    kind: 'takedown',
    title: '视频已下架',
    desc: '这个稿件已被删除或被平台下架，无法观看。',
    icon: '🚫',
    retryable: false
  },
  62004: {
    kind: 'reviewing',
    title: '视频审核中',
    desc: '稿件还在审核，审核通过后就能看了。可以稍后再来。',
    icon: '⏳',
    retryable: true
  },
  62012: {
    kind: 'private',
    title: '仅 UP 主可见',
    desc: '这个视频被设置成了私密，只有 UP 主自己能看到。',
    icon: '👤',
    retryable: false
  },
  /* 稿件管理接口的错误码（我的投稿等场景） */
  127107: {
    kind: 'deleted',
    title: '视频不存在',
    desc: '这个稿件已经被删除。',
    icon: '🗑️',
    retryable: false
  },
  127124: {
    kind: 'deleted',
    title: '视频不存在',
    desc: '找不到这个稿件，可能已被删除。',
    icon: '🗑️',
    retryable: false
  },
  123004: {
    kind: 'deleted',
    title: '视频不存在',
    desc: '找不到这个稿件，可能已被删除。',
    icon: '🗑️',
    retryable: false
  },
  123005: {
    kind: 'deleted',
    title: '视频已被删除',
    desc: '这个稿件已经被 UP 主删除。',
    icon: '🗑️',
    retryable: false
  },
  123040: {
    kind: 'deleted',
    title: '视频不存在',
    desc: '找不到这个视频，可能已被删除。',
    icon: '🗑️',
    retryable: false
  },
  123041: {
    kind: 'deleted',
    title: '视频已被删除',
    desc: '这个视频已经被 UP 主删除。',
    icon: '🗑️',
    retryable: false
  }
}

/**
 * 根据错误对象解析出可读的提示。
 *
 * @param err  捕获到的错误（带 code 字段，由 unwrap() 附加）
 */
export function parseVideoError(err: unknown): VideoErrorInfo {
  const e = err as Error & { code?: number }
  const code = typeof e?.code === 'number' ? e.code : undefined
  const rawMsg = (e?.message || '').trim()

  // 1. 精确匹配错误码
  if (code !== undefined && CODE_MAP[code]) {
    const hit = CODE_MAP[code]
    return {
      kind: hit.kind,
      title: hit.title,
      desc: hit.desc,
      icon: hit.icon,
      retryable: hit.retryable
    }
  }

  /* 2. 没有命中映射时，按 message 文本猜。
   *
   * B 站有些接口不返回 code，只给一句中文 message；
   * 另外网络错误（fetch failed / timeout）也没有 code。 */
  if (/timeout|ETIMEDOUT|ECONNRESET|ENOTFOUND|fetch failed|网络/i.test(rawMsg)) {
    return {
      kind: 'network',
      title: '网络连接失败',
      desc: '请求没能发出去，检查一下网络连接后重试。',
      icon: '📡',
      retryable: true
    }
  }
  if (/审核/.test(rawMsg)) {
    return {
      kind: 'reviewing',
      title: '视频审核中',
      desc: '稿件还在审核，审核通过后就能看了。',
      icon: '⏳',
      retryable: true
    }
  }
  if (/仅.*可见|私密/.test(rawMsg)) {
    return {
      kind: 'private',
      title: '仅 UP 主可见',
      desc: '这个视频被设置成了私密。',
      icon: '👤',
      retryable: false
    }
  }
  if (/删除|不存在|啥都木有|无视频/.test(rawMsg)) {
    return {
      kind: 'deleted',
      title: '视频不存在',
      desc: '这个稿件可能已被删除。',
      icon: '🗑️',
      retryable: false
    }
  }
  if (/下架|不可见|锁定/.test(rawMsg)) {
    return {
      kind: 'takedown',
      title: '视频已下架',
      desc: '这个稿件已被平台下架，无法观看。',
      icon: '🚫',
      retryable: false
    }
  }
  if (/权限|充电|大会员/.test(rawMsg)) {
    return {
      kind: 'permission',
      title: '无权访问',
      desc: '这个视频有访问限制。',
      icon: '🔒',
      retryable: false
    }
  }

  // 3. 完全未知：保留原始信息，至少让用户知道发生了什么
  return {
    kind: 'unknown',
    title: '加载失败',
    desc: rawMsg || '发生了未知错误，请稍后重试。',
    icon: '⚠️',
    retryable: true
  }
}
