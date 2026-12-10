/**
 * GitHub 网络加速：解决「检查更新能用但下载更新失败」的问题。
 *
 * ## 问题现象
 * 用户网络下 `github.com` 超时，但 `api.github.com` 正常。结果：
 *   - 检查更新能成功（走 api.github.com）
 *   - 下载更新一定失败（走 github.com 拿重定向 + objects.githubusercontent.com 下文件）
 *
 * ## 根因（实测）
 * 系统 DNS 把 `github.com` 解析到 `20.205.243.166`，而这个 IP 在当前
 * 网络下 0/3 全不通。换成 `20.233.83.145` 就能稳定连上（3/3，5.2s）。
 * 也就是说：**不是被墙，是 DNS 给了一个坏 IP**。
 *
 * ## 方案
 * electron-updater 走 Electron 的 `net` 模块（Chromium 网络栈），
 * 所以可以用 Chromium 的 `host-resolver-rules` 开关强制把域名映射到
 * 已知可用的 IP，绕过坏 DNS。这个开关必须在 app ready 之前设置。
 *
 * 难点是 IP 会变、不同网络下可用的 IP 也不同，所以不能硬编码一个。
 * 做法：
 *   1. 启动时异步并发探测一组候选 IP，选最快能用的
 *   2. 探测结果缓存到本地，下次启动直接用（省掉探测耗时）
 *   3. 探测太慢不阻塞启动 —— 先不设规则，探测完再补
 *
 * 注意 `host-resolver-rules` 只能在启动时设置一次，运行时改不了。
 * 所以「探测完再补」的做法是：探测在后台跑，结果写入缓存文件，
 * **下次启动**才生效。首次启动仍走系统 DNS（可能失败）。
 * 为了缓解首次体验，内置一份「实测可用 IP」作为兜底。
 */
import { app } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { request } from 'https'

/** 需要加速的 GitHub 域名 */
const HOSTS = ['github.com', 'api.github.com', 'objects.githubusercontent.com'] as const
type Host = (typeof HOSTS)[number]

/**
 * 内置兜底 IP（2026-12 实测，见 CHANGELOG）。
 *
 * 这些不是「唯一正确」的地址，只是当前网络下能用的。程序会优先用
 * 缓存里的实测结果；缓存不存在时才用这份。
 */
const FALLBACK_IPS: Record<Host, string[]> = {
  /* github.com 和 api.github.com 必须用**不同**的 IP。
   *
   * 实测（2026-12）：把 api.github.com 映射到 github.com 的 IP
   * （20.233.83.145）会返回 301 重定向，跟随重定向后拿到 404，
   * 表现就是「检查更新失败」但网络其实是通的。
   *
   * 只有下面这些 IP 直连 api 才返回 200 + 正确的 JSON：
   *   20.205.243.168 / 140.82.112.6 / 140.82.113.6 / 140.82.114.6 / 140.82.116.6
   */
  'github.com': ['20.233.83.145', '20.200.245.247', '140.82.112.3'],
  'api.github.com': ['20.205.243.168', '140.82.112.6', '140.82.113.6', '140.82.114.6'],
  'objects.githubusercontent.com': ['185.199.108.133', '185.199.109.133']
}

/** 缓存结构：域名 → 实测可用的 IP */
interface IpCache {
  /** 探测时间戳，超过 7 天就重新探测 */
  at: number
  /** 域名 → IP 列表（按速度排序） */
  ips: Partial<Record<Host, string[]>>
}

const CACHE_TTL = 7 * 24 * 3600 * 1000

function cacheFile(): string {
  return join(app.getPath('userData'), 'github-ips.json')
}

function readCache(): IpCache | null {
  try {
    if (!existsSync(cacheFile())) return null
    const parsed = JSON.parse(readFileSync(cacheFile(), 'utf8')) as IpCache
    if (!parsed || typeof parsed.at !== 'number') return null
    if (Date.now() - parsed.at > CACHE_TTL) return null
    return parsed
  } catch {
    return null
  }
}

function writeCache(ips: Partial<Record<Host, string[]>>): void {
  try {
    writeFileSync(cacheFile(), JSON.stringify({ at: Date.now(), ips }, null, 2), 'utf8')
  } catch {
    /* 写缓存失败不影响主流程 */
  }
}

/**
 * 探测单个 IP 是否可用，返回耗时（ms），不可用返回 null。
 *
 * 用 `https.request` 直连 IP，SNI 和 Host 头都设成真实域名 ——
 * 这样 TLS 握手和路由都是对真实站点的，测出来的结果可信。
 */
function probeIp(host: string, ip: string, timeout = 4000): Promise<number | null> {
  return new Promise((resolve) => {
    const started = Date.now()
    const req = request(
      {
        hostname: ip,
        servername: host,
        port: 443,
        path: '/',
        method: 'HEAD',
        headers: { Host: host, 'User-Agent': 'BiliDesktop' },
        timeout,
        /* 用 IP 直连，证书 CN 仍是域名，这里只测连通性不校验证书 */
        rejectUnauthorized: false
      },
      (res) => {
        res.resume()
        /* 任何 HTTP 响应都算「连通」（404/403 也说明 TLS 通了） */
        resolve(Date.now() - started)
      }
    )
    req.on('timeout', () => {
      req.destroy()
      resolve(null)
    })
    req.on('error', () => resolve(null))
    req.end()
  })
}

/**
 * 并发探测所有候选 IP，返回每个域名下按速度排序的可用 IP。
 */
export async function probeAll(): Promise<Partial<Record<Host, string[]>>> {
  const out: Partial<Record<Host, string[]>> = {}
  await Promise.all(
    HOSTS.map(async (host) => {
      const candidates = FALLBACK_IPS[host]
      const results = await Promise.all(
        candidates.map(async (ip) => ({ ip, ms: await probeIp(host, ip) }))
      )
      const alive = results
        .filter((r): r is { ip: string; ms: number } => r.ms !== null)
        .sort((a, b) => a.ms - b.ms)
        .map((r) => r.ip)
      if (alive.length > 0) out[host] = alive
    })
  )
  return out
}

/**
 * 生成 Chromium `host-resolver-rules` 的值。
 *
 * 格式：`MAP host ip, MAP host2 ip2`。
 * 每个域名只映射第一个（最快的）IP —— 映射多个不会轮询，
 * Chromium 只认第一条。
 */
function buildRules(ips: Partial<Record<Host, string[]>>): string {
  const rules: string[] = []
  for (const host of HOSTS) {
    const list = ips[host]
    if (list && list.length > 0) rules.push(`MAP ${host} ${list[0]}`)
  }
  return rules.join(', ')
}

/**
 * 在 app ready 之前调用：设置 host-resolver-rules。
 *
 * 优先用缓存里的实测 IP；没有缓存用内置兜底。
 * 无论哪种，都能解决「DNS 返回坏 IP」的问题。
 */
export function applyGithubDnsFix(): void {
  const cached = readCache()
  const ips = cached?.ips && Object.keys(cached.ips).length > 0 ? cached.ips : FALLBACK_IPS
  const rules = buildRules(ips)
  if (!rules) return
  app.commandLine.appendSwitch('host-resolver-rules', rules)
}

/**
 * app ready 之后调用：后台重新探测 IP，结果存缓存供下次启动用。
 *
 * 为什么不在启动时同步探测：探测要 2-4 秒，会让窗口迟迟不显示。
 * 而且 `host-resolver-rules` 启动后改不了，本次探测对当前进程无效，
 * 只有写入缓存对下次启动有意义。
 */
export function refreshGithubIpsInBackground(): void {
  void (async () => {
    try {
      const ips = await probeAll()
      if (Object.keys(ips).length > 0) {
        writeCache(ips)
      }
    } catch {
      /* 探测失败静默忽略，下次启动继续用旧缓存/兜底 */
    }
  })()
}
