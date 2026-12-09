/**
 * 弹幕获取。
 *
 * B 站有两个弹幕接口：
 *  1. 旧 XML 接口 /x/v1/dm/list.so?oid=cid
 *     —— 已废弃，**有 1200 条硬上限**，弹幕多的视频只能拿到一小部分
 *        （实测某视频官方 16162 条，旧接口只给 1200 条）。
 *  2. 新分段接口 /x/v2/dm/web/seg.so?type=1&oid=cid&pid=aid&segment_index=N
 *     —— protobuf 格式，每段覆盖 6 分钟，无条数上限。
 *
 * 这里实现新接口 + 手写 protobuf 解析（不引入依赖）。
 * 解析失败时回退到旧接口，保证兼容性。
 */
import { requestBinary, requestText } from './http'
import type { DanmakuItem } from '../../shared/types'

/* ============ 极简 protobuf 解析 ============ */

/** 读取 varint */
function readVarint(buf: Uint8Array, pos: number): { value: number; pos: number } | null {
  let result = 0
  let shift = 0
  let byte: number
  do {
    if (pos >= buf.length) return null
    byte = buf[pos++]
    result += (byte & 0x7f) * Math.pow(2, shift)
    shift += 7
    if (shift > 63) return null
  } while (byte & 0x80)
  return { value: result, pos }
}

interface PbField {
  /** wire type 0 = varint, 2 = length-delimited */
  type: 0 | 2
  value: number | Uint8Array
}

/** 解析一层 protobuf，返回 字段号 -> 值数组 */
function parseFields(buf: Uint8Array): Map<number, PbField[]> {
  const fields = new Map<number, PbField[]>()
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    if (!tag) break
    pos = tag.pos
    const fieldNum = Math.floor(tag.value / 8)
    const wireType = tag.value % 8
    if (wireType === 0) {
      const v = readVarint(buf, pos)
      if (!v) break
      pos = v.pos
      const arr = fields.get(fieldNum) ?? []
      arr.push({ type: 0, value: v.value })
      fields.set(fieldNum, arr)
    } else if (wireType === 2) {
      const len = readVarint(buf, pos)
      if (!len) break
      pos = len.pos
      const slice = buf.subarray(pos, pos + len.value)
      pos += len.value
      const arr = fields.get(fieldNum) ?? []
      arr.push({ type: 2, value: slice })
      fields.set(fieldNum, arr)
    } else if (wireType === 5) {
      pos += 4
    } else if (wireType === 1) {
      pos += 8
    } else {
      break
    }
  }
  return fields
}

/** 取第一个 varint 值 */
function num(fields: Map<number, PbField[]>, field: number, def = 0): number {
  const f = fields.get(field)?.[0]
  return f && f.type === 0 && typeof f.value === 'number' ? f.value : def
}

/** 取第一个字符串值 */
function str(fields: Map<number, PbField[]>, field: number): string {
  const f = fields.get(field)?.[0]
  if (!f || f.type !== 2 || typeof f.value === 'number') return ''
  try {
    return new TextDecoder('utf-8').decode(f.value)
  } catch {
    return ''
  }
}

/**
 * 解析一个弹幕分段。
 *
 * DanmakuElem 字段（实测）：
 *   1  id            (varint)
 *   2  progress      (varint, 毫秒)
 *   3  mode          (varint)
 *   4  fontsize      (varint)
 *   5  color         (varint, RGB 十进制)
 *   7  content       (string)
 *   8  ctime         (varint)
 */
function parseSegment(buf: Uint8Array): DanmakuItem[] {
  const root = parseFields(buf)
  const elems = root.get(1) ?? []
  const items: DanmakuItem[] = []
  for (const el of elems) {
    if (el.type !== 2 || typeof el.value === 'number') continue
    const f = parseFields(el.value)
    const time = num(f, 2) / 1000
    const mode = num(f, 3)
    const size = num(f, 4) || 25
    const color = num(f, 5)
    const text = str(f, 7)
    if (!Number.isFinite(time) || !text) continue
    // 只保留滚动/顶部/底部，忽略代码弹幕等
    if (![1, 2, 3, 4, 5].includes(mode)) continue
    items.push({
      time,
      mode,
      size,
      color: Number.isFinite(color) && color > 0 ? color : 0xffffff,
      text
    })
  }
  return items
}

/* ============ 旧接口（回退用） ============ */

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

async function fetchDanmakuLegacy(cid: number): Promise<DanmakuItem[]> {
  let xml: string
  try {
    xml = await requestText(`https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}`)
  } catch {
    return []
  }
  const items: DanmakuItem[] = []
  const re = /<d\s+p="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1].split(',')
    if (attrs.length < 4) continue
    const time = Number(attrs[0])
    const mode = Number(attrs[1])
    const size = Number(attrs[2])
    const color = Number(attrs[3])
    const text = decodeXmlEntities(m[2])
    if (!Number.isFinite(time) || !text) continue
    if (![1, 2, 3, 4, 5].includes(mode)) continue
    items.push({ time, mode, size: size || 25, color: Number.isFinite(color) ? color : 0xffffff, text })
  }
  return items
}

/* ============ 对外接口 ============ */

/**
 * 获取弹幕（新分段接口，自动遍历所有分段）。
 *
 * 分段规则：每段覆盖 6 分钟（360 秒）。
 *
 * 关键坑：某一段没有弹幕时接口返回 200 + 0 字节空响应。
 * 早期实现「连续两段为空就 break」，导致：
 *  - 视频开头 12 分钟没人发弹幕 → 第 1、2 段为空 → 直接放弃，
 *    整个视频一条弹幕都没有（表现为「有的视频有弹幕有的没有」）
 *  - 视频中间某 12 分钟没弹幕 → 后半段弹幕全部丢失
 * 现在改为按 duration 精确计算分段数，空段只跳过不终止。
 *
 * @param cid      视频 cid
 * @param aid      视频 aid（新接口的 pid 参数，缺省时退化为只用 cid）
 * @param duration 视频时长（秒）。用于计算分段数；缺省时按上限遍历
 */
/**
 * 弹幕缓存：cid → { at, items }。
 *
 * 同一个视频在详情页和刷视频页会各拉一次完整分段（2 小时视频 = 21 段），
 * 没有缓存时纯浪费流量和时间。playUrl 早就做了 10 分钟缓存，这里对齐。
 */
const danmakuCache = new Map<number, { at: number; items: DanmakuItem[] }>()
const DANMAKU_TTL_MS = 10 * 60 * 1000
const DANMAKU_CACHE_MAX = 30

export async function fetchDanmaku(
  cid: number,
  aid?: number,
  duration?: number
): Promise<DanmakuItem[]> {
  if (!cid) return []

  // 命中缓存直接返回（浅拷贝避免调用方改动缓存）
  const hit = danmakuCache.get(cid)
  if (hit && Date.now() - hit.at < DANMAKU_TTL_MS) {
    return hit.items.slice()
  }

  const all: DanmakuItem[] = []
  const seen = new Set<string>()
  /** 每段 6 分钟 */
  const SEG_SECONDS = 360
  /** 安全上限，防止异常 duration 导致请求过多 */
  const MAX_SEG = 100

  // 由时长推算需要请求多少段；时长未知时退回保守值
  const segCount =
    duration && duration > 0
      ? Math.min(MAX_SEG, Math.ceil(duration / SEG_SECONDS) + 1)
      : 20

  /* 分段并发拉取（最多 4 个并发）。
   *
   * 原来是串行 + 每段固定 sleep 120ms：2 小时视频 21 段 = 21 × 120ms
   * = 2.5 秒纯等待，加上每段请求本身的耗时，用户要等好几秒才看到弹幕。
   * 改为有限并发后总耗时接近「最慢那一段」，同时并发数受控避免风控。 */
  const CONCURRENCY = 4
  const indices = Array.from({ length: segCount }, (_, i) => i + 1)

  const fetchSegment = async (idx: number): Promise<DanmakuItem[]> => {
    const qs = aid
      ? `type=1&oid=${cid}&pid=${aid}&segment_index=${idx}`
      : `type=1&oid=${cid}&segment_index=${idx}`
    try {
      const buf = await requestBinary(`https://api.bilibili.com/dm/web/seg.so?${qs}`)
      // 空段只跳过，绝不终止：空段说明这 6 分钟没人发弹幕，
      // 后面的分段仍然可能有大量弹幕。
      if (buf.length === 0) return []
      return parseSegment(buf)
    } catch {
      // 单段失败不影响其他段（风控/超时都只跳过这一段）
      return []
    }
  }

  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < indices.length) {
      const myIdx = indices[cursor]
      cursor += 1
      const seg = await fetchSegment(myIdx)
      for (const d of seg) {
        // 去重：同时间同内容视为同一条
        const key = `${d.time}|${d.text}`
        if (seen.has(key)) continue
        seen.add(key)
        all.push(d)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, indices.length) }, () => worker())
  )

  // 新接口完全失败时回退旧接口
  if (all.length === 0) {
    return fetchDanmakuLegacy(cid)
  }

  const sorted = all.sort((a, b) => a.time - b.time)

  // 写入缓存（限制条数，避免长期运行内存膨胀）
  if (danmakuCache.size >= DANMAKU_CACHE_MAX) {
    const oldest = danmakuCache.keys().next().value
    if (oldest !== undefined) danmakuCache.delete(oldest)
  }
  danmakuCache.set(cid, { at: Date.now(), items: sorted })

  return sorted
}
