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
import { Readable, PassThrough } from 'stream'
import { pipeline } from 'stream/promises'
import { app } from 'electron'
import type { DownloadTask, FfmpegStatus, PlayInfo } from '../shared/types'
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

/**
 * 校验已完成任务的文件是否还在磁盘上。
 *
 * 用户在资源管理器里删掉下载的文件后，任务记录仍然留着，
 * 面板会一直显示「已完成」，点「打开」却没反应 —— 很容易让人以为
 * 是软件出了问题。这里把文件已不存在的任务标成 missing。
 *
 * 只检查 done 状态（其他状态本来就没有最终文件）。
 */
export function refreshTaskFiles(): DownloadTask[] {
  for (const task of tasks.values()) {
    if (task.status !== 'done' || !task.filePath) continue
    let exists = false
    try {
      exists = existsSync(task.filePath)
    } catch {
      exists = false
    }
    if (!exists) {
      task.status = 'missing'
      task.error = '文件已被删除或移动'
      onProgress({ ...task })
    }
  }
  return [...tasks.values()]
}

/** 移除一条任务记录（不会删除磁盘文件） */
export function removeTask(id: string): boolean {
  if (active.has(id)) return false
  return tasks.delete(id)
}

/** 清空所有已结束的任务记录 */
export function clearFinishedTasks(): number {
  let n = 0
  for (const [id, task] of tasks) {
    if (active.has(id)) continue
    if (task.status === 'done' || task.status === 'error' || task.status === 'missing') {
      tasks.delete(id)
      n++
    }
  }
  return n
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
  const nodeStream = Readable.fromWeb(res.body as import('stream/web').ReadableStream)

  /* 进度统计必须用 pipeline 的 transform，不能直接给 nodeStream 挂 'data'。
   *
   * 原因：给可读流挂 'data' 监听器会把它切到「流动模式」，数据被监听器
   * 消费掉一部分，pipeline 就只拿到剩下的部分 —— 写进文件的是残缺内容。
   * 实测表现：34MB 的视频流最后只写入了约 3MB，合并出的 mp4 只有 15 秒。
   *
   * 正确做法：插一个 PassThrough 到管道里统计字节数，让 pipeline 独占数据流。
   */
  const counter = new PassThrough()
  counter.on('data', (chunk: Buffer) => {
    received += chunk.length
    onChunk(received, total)
  })

  await pipeline(nodeStream, counter, out, { signal })

  /* pipeline 的 resolve 只保证流已结束，不保证 fd 已 fsync 落盘。
   * 等 'finish' 事件确保数据真正写完，再 statSync 才能拿到真实大小。 */
  const size = await new Promise<number>((resolve, reject) => {
    if (out.closed) {
      try {
        resolve(statSync(dest).size)
      } catch (err) {
        reject(err as Error)
      }
      return
    }
    out.once('close', () => {
      try {
        resolve(statSync(dest).size)
      } catch (err) {
        reject(err as Error)
      }
    })
    out.once('error', reject)
  })

  /* 完整性校验：content-length 与实际写入不一致就报错。
   * 宁可失败重试备用 CDN，也不要把残缺文件交给 ffmpeg —— 那会产出一个
   * 「看起来成功、实际只有前 15 秒」的视频，用户完全无从察觉。 */
  if (total > 0 && size !== total) {
    try {
      unlinkSync(dest)
    } catch {
      /* 忽略 */
    }
    throw new Error(`下载不完整：期望 ${total} 字节，实际 ${size} 字节`)
  }

  return size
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

/**
 * 查询 ffmpeg 状态。
 *
 * 用户反馈「安装后不知道下载合并能不能用」—— 之前没有任何界面能看到
 * ffmpeg 到底有没有、在哪。这里把路径、来源、版本一并返回给设置页。
 */
export async function getFfmpegStatus(): Promise<FfmpegStatus> {
  const bin = resolveFfmpeg()

  /* 判断来源：内置路径 vs 用户配置 vs PATH */
  let source: FfmpegStatus['source'] = 'none'
  try {
    const cfg = getSettings().ffmpegPath
    if (cfg && bin === cfg) source = 'custom'
    else if (bin && bin !== 'ffmpeg') source = 'bundled'
    else if (bin === 'ffmpeg') source = 'path'
  } catch {
    /* 忽略 */
  }

  if (!bin) return { available: false, path: null, source: 'none' }

  const version = await new Promise<string | undefined>((resolve) => {
    try {
      const p = spawn(bin, ['-version'], { windowsHide: true })
      let out = ''
      p.stdout.on('data', (d) => {
        out += d.toString()
        if (out.length > 2000) out = out.slice(0, 2000)
      })
      p.on('error', () => resolve(undefined))
      p.on('exit', (code) => {
        if (code !== 0) return resolve(undefined)
        // 首行形如 "ffmpeg version N-92722-gf22fcd4483 Copyright ..."
        const m = out.match(/ffmpeg version (\S+)/i)
        resolve(m ? m[1] : 'unknown')
      })
    } catch {
      resolve(undefined)
    }
  })

  return {
    available: version !== undefined,
    path: bin,
    source: version === undefined ? 'none' : source,
    version
  }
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
  /* 已完成的流字节数。音频阶段上报进度时要把视频的大小累加进来，
   * 否则 UI 上「已下载」会从 34MB 突然掉回 1.4MB，看着像倒退。 */
  let videoDone = 0
  let audioTotal = 0

  const report = (received: number, total: number): void => {
    const now = Date.now()
    // 节流：最多每 400ms 上报一次，避免 IPC 洪泛
    if (now - lastTick < 400 && received < total) return
    const dt = (now - lastTick) / 1000
    const overall = videoDone + received
    task.receivedBytes = overall
    task.totalBytes = total + videoDone
    task.speed = dt > 0 ? (overall - lastBytes) / dt : 0
    // 视频占总进度 90%，音频占 10%
    task.progress = total > 0 ? Math.min(90, (received / total) * 90) : 0
    lastTick = now
    lastBytes = overall
    onProgress({ ...task })
  }

  // ---- 下载视频流 ----
  let ok = false
  for (const url of [video.baseUrl, ...video.backupUrl]) {
    try {
      videoDone = await downloadStream(url, videoFile, controller.signal, report)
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
        audioTotal = await downloadStream(url, audioFile, controller.signal, (r, t) => {
          const p = t > 0 ? 90 + Math.min(9, (r / t) * 9) : 90
          task.progress = p
          task.receivedBytes = videoDone + r
          task.totalBytes = videoDone + t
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
    task.error = ffmpegReady
      ? undefined
      : '未检测到 ffmpeg，已保存分离的音视频文件（视频为 .m4s，可用播放器或 ffmpeg 手动合并）'
  }

  /* 用最终文件真实大小覆盖进度统计。
   * 合并后的 mp4 与「视频流 + 音频流」之和略有差异（封装开销），
   * 直接取 statSync 才和用户在资源管理器里看到的一致。 */
  try {
    const finalSize = statSync(task.filePath).size
    task.receivedBytes = finalSize
    task.totalBytes = finalSize
  } catch {
    /* 取不到就保留流字节数 */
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
