/**
 * 轻量二维码生成器（无第三方依赖）。
 *
 * 实现要点：Byte 模式编码 + 版本自适应 + Reed-Solomon 纠错 + 掩码评分。
 * 支持版本 1-10（可容纳约 270 字节），足以覆盖 B 站登录 URL（约 60 字符）。
 * 仅生成 PNG dataURL，供 <img> 使用。
 */

/** 纠错等级：L=0, M=1, Q=2, H=3 */
type ECLevel = 0 | 1 | 2 | 3

/** 每个版本、每个纠错等级的分块参数：[每块纠错码字数, 块数组1, 组1块数, 块数组2, 组2块数] */
const EC_BLOCKS: Record<number, Record<ECLevel, [number, number, number, number, number]>> = {
  1: { 0: [7, 1, 19, 0, 0], 1: [10, 1, 16, 0, 0], 2: [13, 1, 13, 0, 0], 3: [17, 1, 9, 0, 0] },
  2: { 0: [10, 1, 34, 0, 0], 1: [16, 1, 28, 0, 0], 2: [22, 1, 22, 0, 0], 3: [28, 1, 16, 0, 0] },
  3: { 0: [15, 1, 55, 0, 0], 1: [26, 1, 44, 0, 0], 2: [18, 2, 17, 0, 0], 3: [22, 2, 13, 0, 0] },
  4: { 0: [20, 1, 80, 0, 0], 1: [18, 2, 32, 0, 0], 2: [26, 2, 24, 0, 0], 3: [16, 4, 9, 0, 0] },
  5: { 0: [26, 1, 108, 0, 0], 1: [24, 2, 43, 0, 0], 2: [18, 2, 15, 2, 16], 3: [22, 2, 11, 2, 12] },
  6: { 0: [18, 2, 68, 0, 0], 1: [16, 4, 27, 0, 0], 2: [24, 4, 19, 0, 0], 3: [28, 4, 15, 0, 0] },
  7: { 0: [20, 2, 78, 0, 0], 1: [18, 4, 31, 0, 0], 2: [18, 2, 14, 4, 15], 3: [26, 4, 13, 1, 14] },
  8: { 0: [24, 2, 97, 0, 0], 1: [22, 2, 38, 2, 39], 2: [22, 4, 18, 2, 19], 3: [26, 4, 14, 2, 15] },
  9: { 0: [30, 2, 116, 0, 0], 1: [22, 3, 36, 2, 37], 2: [20, 4, 16, 4, 17], 3: [24, 4, 12, 4, 13] },
  10: { 0: [18, 2, 68, 2, 69], 1: [26, 4, 43, 1, 44], 2: [24, 6, 19, 2, 20], 3: [28, 6, 15, 2, 16] }
}

/** 各版本对齐图案中心坐标 */
const ALIGN_POS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50]
}

/** 格式信息（纠错等级 + 掩码）查表，已做 BCH(15,5) 编码与异或 0x5412 */
const FORMAT_INFO: number[] = (() => {
  const table: number[] = []
  const ecBits = [1, 0, 3, 2] // L, M, Q, H 的 2 位表示
  for (let i = 0; i < 32; i++) {
    const data = (ecBits[Math.floor(i / 8)] << 3) | (i % 8)
    let d = data << 10
    const g = 0b10100110111
    for (let j = 14; j >= 10; j--) {
      if ((d >> j) & 1) d ^= g << (j - 10)
    }
    table.push(((data << 10) | d) ^ 0b101010000010010)
  }
  return table
})()

/** 版本信息（仅版本 7+ 需要）BCH(18,6) */
function versionInfo(version: number): number {
  let d = version << 12
  const g = 0b1111100100101
  for (let j = 17; j >= 12; j--) {
    if ((d >> j) & 1) d ^= g << (j - 12)
  }
  return (version << 12) | d
}

/** ---------- GF(256) 运算（生成多项式 0x11d） ---------- */
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)

;((): void => {
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return EXP[LOG[a] + LOG[b]]
}

/** 计算生成多项式系数 */
function rsGeneratorPoly(degree: number): number[] {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly
}

/** Reed-Solomon 纠错码字计算 */
function rsEncode(data: number[], ecCount: number): number[] {
  const gen = rsGeneratorPoly(ecCount)
  const result = new Array<number>(ecCount).fill(0)
  for (const byte of data) {
    const factor = byte ^ result[0]
    result.shift()
    result.push(0)
    for (let i = 0; i < ecCount; i++) {
      result[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return result
}

/** ---------- 位流写入器 ---------- */
class BitBuffer {
  bits: number[] = []

  put(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.bits.push((value >> i) & 1)
    }
  }
}

/** 文本转 UTF-8 字节 */
function toUtf8Bytes(text: string): number[] {
  const encoder = new TextEncoder()
  return Array.from(encoder.encode(text))
}

/**
 * 主函数：把文本编码为布尔矩阵（true = 黑）
 */
function encodeToMatrix(text: string, ecLevel: ECLevel = 1): boolean[][] {
  const data = toUtf8Bytes(text)

  // ---- 1. 选择最小可用版本 ----
  let version = 1
  for (; version <= 10; version++) {
    const [, , c1, , c2] = EC_BLOCKS[version][ecLevel]
    const totalDataCodewords = EC_BLOCKS[version][ecLevel][2] * EC_BLOCKS[version][ecLevel][1] +
      EC_BLOCKS[version][ecLevel][4] * EC_BLOCKS[version][ecLevel][3]
    void c1
    void c2
    // 4 位模式 + 字符计数位（版本 1-9 为 8 位）+ 数据
    const countBits = version < 10 ? 8 : 16
    const neededBits = 4 + countBits + data.length * 8
    if (neededBits <= totalDataCodewords * 8) break
  }
  if (version > 10) throw new Error('内容过长，无法生成二维码')

  const blockInfo = EC_BLOCKS[version][ecLevel]
  const [ecCodewordsPerBlock, numBlocks1, dataCodewords1, numBlocks2, dataCodewords2] = blockInfo
  const totalDataCodewords = numBlocks1 * dataCodewords1 + numBlocks2 * dataCodewords2

  // ---- 2. 构造数据位流 ----
  const buffer = new BitBuffer()
  buffer.put(0b0100, 4) // Byte 模式
  buffer.put(data.length, version < 10 ? 8 : 16)
  for (const b of data) buffer.put(b, 8)

  // 终止符
  const maxBits = totalDataCodewords * 8
  const terminator = Math.min(4, maxBits - buffer.bits.length)
  buffer.put(0, terminator)

  // 补齐到字节边界
  while (buffer.bits.length % 8 !== 0) buffer.bits.push(0)

  // 转字节
  const dataCodewords: number[] = []
  for (let i = 0; i < buffer.bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | buffer.bits[i + j]
    dataCodewords.push(byte)
  }

  // 填充字节 0xEC / 0x11 交替
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (dataCodewords.length < totalDataCodewords) {
    dataCodewords.push(padBytes[padIdx % 2])
    padIdx++
  }

  // ---- 3. 分块 + RS 纠错 ----
  const blocks: number[][] = []
  let offset = 0
  for (let i = 0; i < numBlocks1; i++) {
    blocks.push(dataCodewords.slice(offset, offset + dataCodewords1))
    offset += dataCodewords1
  }
  for (let i = 0; i < numBlocks2; i++) {
    blocks.push(dataCodewords.slice(offset, offset + dataCodewords2))
    offset += dataCodewords2
  }

  const ecBlocks = blocks.map((b) => rsEncode(b, ecCodewordsPerBlock))

  // ---- 4. 交织 ----
  const maxDataLen = Math.max(...blocks.map((b) => b.length))
  const interleaved: number[] = []
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of blocks) {
      if (i < b.length) interleaved.push(b[i])
    }
  }
  for (let i = 0; i < ecCodewordsPerBlock; i++) {
    for (const b of ecBlocks) {
      interleaved.push(b[i])
    }
  }

  // ---- 5. 构建矩阵 ----
  const size = version * 4 + 17
  const modules: (boolean | null)[][] = Array.from({ length: size }, () =>
    new Array<boolean | null>(size).fill(null)
  )
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  const setModule = (x: number, y: number, dark: boolean, func = true): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    modules[y][x] = dark
    if (func) isFunction[y][x] = true
  }

  // 定位图案
  const finderPositions: [number, number][] = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7]
  ]
  for (const [fx, fy] of finderPositions) {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const x = fx + dx
        const y = fy + dy
        const inRange = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6
        const isBorder = dx === 0 || dx === 6 || dy === 0 || dy === 6
        const isCenter = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4
        setModule(x, y, inRange && (isBorder || isCenter))
      }
    }
  }

  // 定时图案
  for (let i = 8; i < size - 8; i++) {
    setModule(i, 6, i % 2 === 0)
    setModule(6, i, i % 2 === 0)
  }

  // 对齐图案
  const alignPos = ALIGN_POS[version]
  for (const ay of alignPos) {
    for (const ax of alignPos) {
      // 跳过与定位图案重叠的位置
      if ((ax <= 8 && ay <= 8) || (ax >= size - 9 && ay <= 8) || (ax <= 8 && ay >= size - 9)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy))
          setModule(ax + dx, ay + dy, dist !== 1)
        }
      }
    }
  }

  // 固定黑点
  setModule(8, size - 8, true)

  // 预留格式信息区域
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setModule(8, i, false)
      setModule(i, 8, false)
    }
  }
  setModule(8, size - 8, true)
  for (let i = 0; i < 8; i++) {
    setModule(size - 1 - i, 8, false)
    setModule(8, size - 1 - i, false)
  }

  // 版本信息（版本 7+）
  if (version >= 7) {
    const vInfo = versionInfo(version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vInfo >> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = (i % 3) + size - 11
      setModule(a, b, bit)
      setModule(b, a, bit)
    }
  }

  // ---- 6. 放置数据（之字形） ----
  let bitIndex = 0
  const totalBits = interleaved.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5 // 跳过定时列
    for (let vert = 0; vert < size; vert++) {
      const y = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const x = right - j
        if (isFunction[y][x]) continue
        let bit = false
        if (bitIndex < totalBits) {
          const byte = interleaved[bitIndex >> 3]
          bit = ((byte >> (7 - (bitIndex % 8))) & 1) === 1
          bitIndex++
        }
        modules[y][x] = bit
      }
    }
    upward = !upward
  }

  // ---- 7. 掩码选择 ----
  const baseMatrix = modules.map((row) => row.map((v) => v === true))

  let bestMask = 0
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseMatrix.map((row) => row.slice())
    applyMask(candidate, isFunction, mask)
    writeFormat(candidate, ecLevel, mask, size)
    const score = scoreMatrix(candidate, size)
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
    }
  }

  const finalMatrix = baseMatrix.map((row) => row.slice())
  applyMask(finalMatrix, isFunction, bestMask)
  writeFormat(finalMatrix, ecLevel, bestMask, size)
  return finalMatrix
}

/** 应用掩码规则（仅非功能区） */
function applyMask(matrix: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = matrix.length
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (isFunction[y][x]) continue
      let invert = false
      switch (mask) {
        case 0:
          invert = (x + y) % 2 === 0
          break
        case 1:
          invert = y % 2 === 0
          break
        case 2:
          invert = x % 3 === 0
          break
        case 3:
          invert = (x + y) % 3 === 0
          break
        case 4:
          invert = (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
          break
        case 5:
          invert = ((x * y) % 2) + ((x * y) % 3) === 0
          break
        case 6:
          invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
          break
        case 7:
          invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
          break
      }
      if (invert) matrix[y][x] = !matrix[y][x]
    }
  }
}

/** 写入格式信息到矩阵 */
function writeFormat(matrix: boolean[][], ecLevel: ECLevel, mask: number, size: number): void {
  const idx = (ecLevel << 3) | mask
  const bits = FORMAT_INFO[idx]

  // 左上角
  for (let i = 0; i < 15; i++) {
    const bit = ((bits >> i) & 1) === 1
    if (i < 6) {
      matrix[i][8] = bit
    } else if (i === 6) {
      matrix[7][8] = bit
    } else if (i === 7) {
      matrix[8][8] = bit
    } else if (i === 8) {
      matrix[8][7] = bit
    } else {
      matrix[8][14 - i] = bit
    }
  }
  // 右上角 + 左下角副本
  for (let i = 0; i < 8; i++) {
    matrix[8][size - 1 - i] = ((bits >> i) & 1) === 1
    matrix[size - 1 - i][8] = ((bits >> (14 - i)) & 1) === 1
  }
  matrix[size - 8][8] = true
}

/** 掩码评分（简化版，取惩罚分最低的掩码） */
function scoreMatrix(matrix: boolean[][], size: number): number {
  let score = 0

  // 规则 1：同色连续 5 个以上
  for (let y = 0; y < size; y++) {
    let run = 1
    for (let x = 1; x < size; x++) {
      if (matrix[y][x] === matrix[y][x - 1]) {
        run++
      } else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }
  for (let x = 0; x < size; x++) {
    let run = 1
    for (let y = 1; y < size; y++) {
      if (matrix[y][x] === matrix[y - 1][x]) {
        run++
      } else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }

  // 规则 2：2x2 同色块
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const v = matrix[y][x]
      if (v === matrix[y][x + 1] && v === matrix[y + 1][x] && v === matrix[y + 1][x + 1]) score += 3
    }
  }

  // 规则 3：黑白比例
  let dark = 0
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (matrix[y][x]) dark++
  }
  const percent = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(percent - 50) / 5) * 10

  // 规则 4：类似定位图案的 1:1:3:1:1 序列（简化判断）
  const pattern = [true, false, true, true, true, false, true]
  const matches = (getter: (i: number) => boolean, start: number, len: number): boolean => {
    for (let i = 0; i < 7; i++) if (getter(start + i) !== pattern[i]) return false
    // 前后需有 4 个浅色
    const before = start - 4 >= 0
    const after = start + 7 + 4 <= len
    const lightBefore = !before || [1, 2, 3, 4].every((k) => !getter(start - k))
    const lightAfter = !after || [0, 1, 2, 3].every((k) => !getter(start + 7 + k))
    return lightBefore || lightAfter
  }
  for (let y = 0; y < size; y++) {
    const rowGetter = (i: number): boolean => matrix[y][i]
    for (let x = 0; x <= size - 7; x++) if (matches(rowGetter, x, size)) score += 40
  }
  for (let x = 0; x < size; x++) {
    const colGetter = (i: number): boolean => matrix[i][x]
    for (let y = 0; y <= size - 7; y++) if (matches(colGetter, y, size)) score += 40
  }

  return score
}

/** 生成 SVG 字符串（比 canvas 更清晰，且无跨域问题） */
export function toSvgString(text: string, options: { size?: number; margin?: number } = {}): string {
  const matrix = encodeToMatrix(text)
  const size = options.size ?? 220
  const margin = options.margin ?? 4
  const n = matrix.length
  const cell = size / (n + margin * 2)

  let path = ''
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!matrix[y][x]) continue
      const px = (x + margin) * cell
      const py = (y + margin) * cell
      path += `M${px.toFixed(2)} ${py.toFixed(2)}h${cell.toFixed(2)}v${cell.toFixed(2)}h-${cell.toFixed(2)}z`
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}

/** 生成 PNG/DataURL（用 SVG 编码，浏览器可直接渲染） */
export async function toDataURL(text: string, options: { size?: number; margin?: number } = {}): Promise<string> {
  const svg = toSvgString(text, options)
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export default { toSvgString, toDataURL }
