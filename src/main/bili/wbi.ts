/**
 * B 站 WBI 签名实现。
 *
 * B 站从 2023 年起对搜索、推荐等接口启用 WBI 签名校验：
 *  1. 先请求 nav 接口拿到 img_url / sub_url，取文件名部分得到 mixin_key 原始串
 *  2. 用固定置换表重排得到 mixinKey
 *  3. 请求参数按 key 排序后拼接，加上 wts 时间戳，与 mixinKey 一起 MD5 得到 w_rid
 *
 * mixinKey 每日轮换，因此需要缓存并按天失效。
 *
 * MD5 使用纯 JS 实现，同时兼容 Node 与浏览器（无 crypto/Web Crypto 依赖）。
 */

/** 纯 JS MD5 实现（同步，兼容 Node 与浏览器） */
function md5(text: string): string {
  // 标准的 MD5 实现
  function toBytes(str: string): number[] {
    const bytes: number[] = []
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i)
      if (code < 0x80) bytes.push(code)
      else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
      } else if (code < 0xd800 || code >= 0xe000) {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
      } else {
        i++
        const code2 = str.charCodeAt(i)
        const full = 0x10000 + (((code & 0x3ff) << 10) | (code2 & 0x3ff))
        bytes.push(
          0xf0 | (full >> 18),
          0x80 | ((full >> 12) & 0x3f),
          0x80 | ((full >> 6) & 0x3f),
          0x80 | (full & 0x3f)
        )
      }
    }
    return bytes
  }

  const bytes = toBytes(text)
  const bitLen = bytes.length * 8
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  // 长度（低 32 位 + 高 32 位）
  const low = bitLen & 0xffffffff
  const high = Math.floor(bitLen / 0x100000000)
  bytes.push(low & 0xff, (low >> 8) & 0xff, (low >> 16) & 0xff, (low >> 24) & 0xff)
  bytes.push(high & 0xff, (high >> 8) & 0xff, (high >> 16) & 0xff, (high >> 24) & 0xff)

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ]
  const K = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ]

  for (let i = 0; i < bytes.length; i += 64) {
    const M = new Array(16)
    for (let j = 0; j < 16; j++) {
      M[j] = bytes[i + j * 4] | (bytes[i + j * 4 + 1] << 8) | (bytes[i + j * 4 + 2] << 16) | (bytes[i + j * 4 + 3] << 24)
    }
    let A = a0, B = b0, C = c0, D = d0
    for (let j = 0; j < 64; j++) {
      let F: number, g: number
      if (j < 16) { F = (B & C) | (~B & D); g = j }
      else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16 }
      else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * j) % 16 }
      F = (F + A + K[j] + M[g]) | 0
      A = D
      D = C
      C = B
      B = (B + ((F << S[j]) | (F >>> (32 - S[j])))) | 0
    }
    a0 = (a0 + A) | 0
    b0 = (b0 + B) | 0
    c0 = (c0 + C) | 0
    d0 = (d0 + D) | 0
  }

  function toHex(n: number): string {
    let s = ''
    for (let i = 0; i < 4; i++) {
      s += ((n >>> (i * 8)) & 0xff).toString(16).padStart(2, '0')
    }
    return s
  }
  return toHex(a0) + toHex(b0) + toHex(c0) + toHex(d0)
}

/** 固定的混音置换表（B 站前端硬编码） */
const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41,
  13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34,
  44, 52
]

interface MixinKeyCache {
  key: string
  /** 生成时间（分钟级取整），用于每日轮换判断 */
  createdAt: number
}

let cache: MixinKeyCache | null = null

/**
 * 由 img_key 与 sub_key 计算 mixinKey
 * 规则：拼接两个 key 后，按置换表取前 32 位
 */
export function getMixinKey(imgKey: string, subKey: string): string {
  const raw = imgKey + subKey
  let key = ''
  for (let i = 0; i < 32; i++) {
    key += raw[MIXIN_KEY_ENC_TAB[i]]
  }
  return key
}

/**
 * 从 URL 中提取文件名作为 key，例如
 * https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png -> 7cd084941338484aae1ad9425b84077c
 */
function extractKey(url: string): string {
  return url.slice(url.lastIndexOf('/') + 1).split('.')[0]
}

/**
 * 更新 mixinKey 缓存
 */
export function updateMixinKey(imgUrl: string, subUrl: string): void {
  cache = {
    key: getMixinKey(extractKey(imgUrl), extractKey(subUrl)),
    createdAt: Math.floor(Date.now() / 60000)
  }
}

/**
 * 取得可用的 mixinKey；若未缓存则返回 null（调用方需要先请求 nav）
 */
export function getCachedMixinKey(): string | null {
  return cache?.key ?? null
}

export function hasMixinKey(): boolean {
  return cache !== null
}

/**
 * 为参数对象生成带 wts 与 w_rid 的 WBI 签名参数。
 * 注意：参数值中的 '!\'()*' 字符会被移除（B 站前端同样处理）。
 */
export function signParams(
  mixinKey: string,
  params: Record<string, string | number>
): Record<string, string> {
  const wts = Math.floor(Date.now() / 1000)
  const withTime: Record<string, string | number> = { ...params, wts }

  const cleaned: Record<string, string> = {}
  for (const [k, v] of Object.entries(withTime)) {
    // 过滤特殊字符，避免签名不匹配
    cleaned[k] = String(v).replace(/[!'()*]/g, '')
  }

  const query = Object.keys(cleaned)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(cleaned[k])}`)
    .join('&')

  const wRid = md5(query + mixinKey)
  return { ...cleaned, w_rid: wRid }
}

/**
 * 供调试使用：清空缓存
 */
export function clearMixinKey(): void {
  cache = null
}
