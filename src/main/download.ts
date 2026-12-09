/**
 * 视频下载器。
 *
 * B 站 DASH 音视频分离，需分别下载视频流和音频流再合并。
 * 合并依赖系统 ffmpeg；若未安装则保留分离文件并给出提示。
 */
import { createWriteStream, existsSync, mkdirSync, statSync, unlinkSync } from 'fs'
import { createHash } from 'crypto'
import { join } from 'path'
import { spawn } from 'child_process'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { app } from 'electron'
import type { DownloadTask, PlayInfo } from '../shared/types'
import { getCookieHeader, UA } from './bili/http'
import { getSettings } from './settings'

/** 正在进行的下载：id -> AbortController */
const active = new Map<string, AbortController>()

/** 任务快照 */
const tasks = new Map<string, DownloadTask>()

export type ProgressCallback = (task: DownloadTask) => void

let onProgress: ProgressCallback = () => {}

export function setProgressCallback(cb: ProgressCallback): void {
  onProgress = cb
}

export function getTasks(): DownloadTask[] {
  return [...tasks.values()]
}

/** 生成任务 ID */
function makeId(bvid: string, cid: number, quality: number): string {
  return createHash('md5').update(`${bvid}:${cid}:${quality}`).digest('hex').slice(0, 12)
}

/** 清理 Windows 文件名非法字符 */
function safeFileName(name: string): string {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/, '')
    .slice(0, 80)
    .trim() || 'bilibili_video'
}

/** 带 Cookie 与 Referer 的流式下载，返回下载字节数 */
async function downloadStream(
  url: string,
  dest: string,
  signal: AbortSignal,
  onChunk: (received: number, total: number) => void
): Promise<number> {
  const cookie = await getCookieHeader()
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
      ...(cookie ? { Cookie: cookie } : {})
    },
    signal
  })

  if (!res.ok || !res.body) {
    throw new Error(`下载失败：HTTP ${res.status}`)
  }

  const total = Number(res.headers.get('content-length') ?? 0)
  let received = 0

  const out = createWriteStream(dest)
  // 将 web ReadableStream 转为 Node 可读流
  const nodeStream = Readable.fromWeb(res.body as import('stream/web').ReadableStream)

  nodeStream.on('data', (chunk: Buffer) => {
    received += chunk.length
    onChunk(received, total)
  })

  await pipeline(nodeStream, out, { signal })
  return statSync(dest).size
}

/** 检测 ffmpeg 是否可用，返回其可执行路径（找不到返回 null） */
let cachedFfmpeg: string | null | undefined
export function resolveFfmpeg(): string | null {
  if (cachedFfmpeg !== undefined) return cachedFfmpeg

  const candidates: string[] = []
  // 1. 打包后：resources/ffmpeg.exe（由 extraResources 放入）
  try {
    candidates.push(join(process.resourcesPath, 'ffmpeg.exe'))
  } catch {
    /* 忽略 */
  }
  // 2. 开发态：项目根目录/resources/ffmpeg.exe
  try {
    candidates.push(join(app.getAppPath(), 'resources', 'ffmpeg.exe'))
  } catch {
    /* 忽略 */
  }
  // 3. 当前工作目录
  candidates.push(join(process.cwd(), 'resources', 'ffmpeg.exe'))
  // 4. 用户自定义（若配置了）
  try {
    const cfg = getSettings().ffmpegPath
    if (cfg) candidates.unshift(cfg)
  } catch {
    /* 忽略 */
  }

  for (const p of candidates) {
    try {
      if (existsSync(p)) {
        cachedFfmpeg = p
        return p
      }
    } catch {
      /* 忽略 */
    }
  }

  // 5. 交给 PATH 里的 ffmpeg
  cachedFfmpeg = 'ffmpeg'
  return cachedFfmpeg
}

/** 检测 ffmpeg 是否真的能执行（用于决定是否合并） */
export function hasFfmpeg(): Promise<boolean> {
  const bin = resolveFfmpeg()
  return new Promise((resolve) => {
    try {
      const p = spawn(bin ?? 'ffmpeg', ['-version'], { windowsHide: true })
      p.on('error', () => resolve(false))
      p.on('exit', (code) => resolve(code === 0))
    } catch {
      resolve(false)
    }
  })
}

/** 调用 ffmpeg 合并音视频 */
function mergeWithFfmpeg(videoFile: string, audioFile: string, outFile: string): Promise<void> {
  const bin = resolveFfmpeg() ?? 'ffmpeg'
  return new Promise((resolve, reject) => {
    const args = ['-y', '-i', videoFile, '-i', audioFile, '-c', 'copy', '-shortest', outFile]
    const p = spawn(bin, args, { windowsHide: true })
    let stderr = ''
    p.stderr.on('data', (d) => {
      stderr += d.toString()
      // 只保留最后一段，避免内存膨胀
      if (stderr.length > 8000) stderr = stderr.slice(-4000)
    })
    p.on('error', (err) => reject(new Error(`无法启动 ffmpeg（${bin}）：${err.message}`)))
    p.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg 合并失败（退出码 ${code}）：${stderr.slice(-500)}`))
    })
  })
}

/** 选择最佳音频流（码率最高） */
function pickBestAudio(info: PlayInfo) {
  return [...info.audios].sort((a, b) => b.bandwidth - a.bandwidth)[0]
}

/** 选择指定清晰度的视频流，找不到则降级到最高可用 */
function pickVideo(info: PlayInfo, qn: number) {
  const sameQn = info.videos.filter((v) => v.id === qn)
  if (sameQn.length > 0) {
    // 同清晰度可能有 AVC/HEVC/AV1 多编码，优先 AVC（兼容性最好）
    const avc = sameQn.find((v) => v.codecs.startsWith('avc'))
    return avc ?? sameQn[0]
  }
  return [...info.videos].sort((a, b) => b.id - a.id)[0]
}

/**
 * 启动下载任务。
 * @param info 播放信息（已获取的 dash 流）
 * @param meta 视频元信息
 * @param downloadDir 保存目录
 * @param qn 期望清晰度
 */
export async function startDownload(
  info: PlayInfo,
  meta: { bvid: string; cid: number; title: string },
  downloadDir: string,
  qn: number
): Promise<DownloadTask> {
  const id = makeId(meta.bvid, meta.cid, qn)
  const existing = tasks.get(id)
  if (existing && (existing.status === 'downloading' || existing.status === 'queued')) {
    return existing
  }

  const video = pickVideo(info, qn)
  const audio = pickBestAudio(info)
  if (!video) throw new Error('没有可用的视频流（可能需要登录才能获取）')

  const qualityText = `${video.height ?? '?'}P`

  const task: DownloadTask = {
    id,
    title: meta.title,
    bvid: meta.bvid,
    cid: meta.cid,
    quality: qualityText,
    status: 'queued',
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    speed: 0
  }
  tasks.set(id, task)
  onProgress({ ...task })

  // 异步执行，不阻塞 IPC 返回
  runDownload(id, video, audio, meta, downloadDir).catch((err) => {
    const t = tasks.get(id)
    if (t) {
      t.status = 'error'
      t.error = (err as Error).message
      onProgress({ ...t })
    }
  })

  return { ...task }
}

async function runDownload(
  id: string,
  video: { baseUrl: string; backupUrl: string[] },
  audio: { baseUrl: string; backupUrl: string[] } | undefined,
  meta: { bvid: string; cid: number; title: string },
  downloadDir: string
): Promise<void> {
  const task = tasks.get(id)!
  const controller = new AbortController()
  active.set(id, controller)
  task.status = 'downloading'

  if (!existsSync(downloadDir)) mkdirSync(downloadDir, { recursive: true })

  const base = safeFileName(meta.title)
  const videoFile = join(downloadDir, `${base}.${meta.cid}.video.m4s`)
  const audioFile = join(downloadDir, `${base}.${meta.cid}.audio.m4s`)
  const finalFile = join(downloadDir, `${base}.mp4`)

  let lastTick = Date.now()
  let lastBytes = 0

  const report = (received: number, total: number) => {
    const now = Date.now()
    // 节流：最多每 400ms 上报一次，避免 IPC 洪泛
    if (now - lastTick < 400 && received < total) return
    const dt = (now - lastTick) / 1000
    task.receivedBytes = received
    task.totalBytes = total
    task.speed = dt > 0 ? (received - lastBytes) / dt : 0
    // 视频占总进度 90%，音频占 10%
    task.progress = total > 0 ? Math.min(90, (received / total) * 90) : 0
    lastTick = now
    lastBytes = received
    onProgress({ ...task })
  }

  // ---- 下载视频流 ----
  let ok = false
  for (const url of [video.baseUrl, ...video.backupUrl]) {
    try {
      await downloadStream(url, videoFile, controller.signal, report)
      ok = true
      break
    } catch (err) {
      if (controller.signal.aborted) throw new Error('已取消')
      // 换备用地址重试
    }
  }
  if (!ok) throw new Error('视频流下载失败，请检查网络或登录状态')

  // ---- 下载音频流 ----
  if (audio) {
    ok = false
    for (const url of [audio.baseUrl, ...audio.backupUrl]) {
      try {
        await downloadStream(url, audioFile, controller.signal, (r, t) => {
          const p = t > 0 ? 90 + Math.min(9, (r / t) * 9) : 90
          task.progress = p
          task.receivedBytes = r
          onProgress({ ...task })
        })
        ok = true
        break
      } catch {
        if (controller.signal.aborted) throw new Error('已取消')
      }
    }
    if (!ok) throw new Error('音频流下载失败')
  }

  // ---- 合并 ----
  task.status = 'merging'
  task.progress = 95
  onProgress({ ...task })

  const ffmpegReady = await hasFfmpeg()
  if (ffmpegReady && existsSync(audioFile)) {
    await mergeWithFfmpeg(videoFile, audioFile, finalFile)
    // 清理中间文件
    try {
      unlinkSync(videoFile)
      unlinkSync(audioFile)
    } catch {
      /* 忽略清理失败 */
    }
    task.filePath = finalFile
  } else {
    // 没有 ffmpeg：保留原始分离文件，提示用户
    task.filePath = videoFile
    task.error = ffmpegReady ? undefined : '未检测到 ffmpeg，已保存分离的音视频文件（视频为 .m4s，可用播放器或 ffmpeg 手动合并）'
  }

  task.status = 'done'
  task.progress = 100
  active.delete(id)
  onProgress({ ...task })
}

/** 取消下载 */
export function cancelDownload(id: string): boolean {
  const controller = active.get(id)
  if (controller) {
    controller.abort()
    active.delete(id)
    const task = tasks.get(id)
    if (task) {
      task.status = 'error'
      task.error = '已取消'
      onProgress({ ...task })
    }
    return true
  }
  return false
}
