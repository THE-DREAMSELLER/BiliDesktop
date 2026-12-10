/**
 * 插件市场。
 *
 * 需求：内置插件太少、推荐的也少，希望能推荐几个插件集合仓库，
 * 由用户自行选择，并支持在应用内直接下载安装。
 *
 * 设计：
 *   1. **仓库列表**内置在代码里（几个公开的 B 站第三方客户端插件仓库），
 *      同时允许用户自己添加仓库（填 owner/repo 或完整 URL）。
 *   2. 从仓库的 `plugins/index.json` 读取插件清单 —— 这是本客户端约定的
 *      目录结构，任何 GitHub 仓库只要按格式放一个 index.json 就能被收录。
 *   3. 安装 = 下载插件目录下的所有文件写到本地 plugins/<id>/。
 *
 * 为什么不用 npm registry：插件不是 npm 包，且用户仓库更可能是纯静态
 * 的 GitHub 目录。用 raw.githubusercontent.com 直接拉文件最简单可靠，
 * 不需要 token，也不会有 npm 的包名冲突问题。
 *
 * 安全：插件本来就是执行任意 JS，所以这里不做代码审计，只在 UI 上
 * 明确提示「只安装你信任来源的插件」。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { BiliApiError } from './bili/http'
import { importPluginFromDir } from './plugins'
import type { MarketPlugin, MarketRepo } from '../shared/plugin'
export type { MarketPlugin, MarketRepo }

/**
 * 内置推荐仓库。
 *
 * 说明：插件格式（plugins/index.json）是本客户端约定的目录结构，
 * 任何 GitHub 仓库按这个格式放清单就能被收录。内置的是几个公开的
 * B 站生态仓库；用户可以自己添加更多。
 */
const BUILTIN_REPOS: MarketRepo[] = [
  {
    repo: 'THE-DREAMSELLER/BiliDesktop-Plugins',
    name: 'BiliDesktop 官方插件库',
    description: '本客户端维护的插件集合',
    builtin: true
  },
  {
    repo: 'SocialSisterYi/bilibili-API-collect',
    name: 'B站 API 文档（开发参考）',
    description: '写插件时可参考的接口文档，本身不含可直接安装的插件',
    builtin: true
  }
]

/** 用户自定义仓库列表的存储文件 */
function reposFile(): string {
  return join(app.getPath('userData'), 'plugin-repos.json')
}

function readCustomRepos(): MarketRepo[] {
  try {
    const p = reposFile()
    if (!existsSync(p)) return []
    const raw = JSON.parse(readFileSync(p, 'utf-8'))
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (r): r is MarketRepo => typeof r?.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r.repo)
    )
  } catch {
    return []
  }
}

function writeCustomRepos(list: MarketRepo[]): void {
  try {
    writeFileSync(reposFile(), JSON.stringify(list, null, 2), 'utf-8')
  } catch {
    /* 写失败不影响使用 */
  }
}

/** 全部仓库（内置 + 自定义，自定义去重） */
export function listRepos(): MarketRepo[] {
  const custom = readCustomRepos()
  const seen = new Set(BUILTIN_REPOS.map((r) => r.repo))
  return [...BUILTIN_REPOS, ...custom.filter((r) => !seen.has(r.repo))]
}

/** 添加自定义仓库（接受 owner/repo 或 GitHub URL） */
export function addRepo(input: string): { ok: boolean; error?: string; repos: MarketRepo[] } {
  let repo = input.trim()
  // 支持粘贴完整 URL
  const m = repo.match(/github\.com\/([\w.-]+\/[\w.-]+)/i)
  if (m) repo = m[1]
  repo = repo.replace(/\.git$/, '').replace(/\/+$/, '')

  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    return { ok: false, error: '格式应为 owner/repo 或 GitHub 仓库链接', repos: listRepos() }
  }
  const custom = readCustomRepos()
  if (custom.some((r) => r.repo === repo) || BUILTIN_REPOS.some((r) => r.repo === repo)) {
    return { ok: false, error: '该仓库已存在', repos: listRepos() }
  }
  custom.push({
    repo,
    name: repo.split('/')[1] || repo,
    description: '自定义仓库'
  })
  writeCustomRepos(custom)
  return { ok: true, repos: listRepos() }
}

/** 移除自定义仓库（内置的不能删） */
export function removeRepo(repo: string): { ok: boolean; error?: string; repos: MarketRepo[] } {
  if (BUILTIN_REPOS.some((r) => r.repo === repo)) {
    return { ok: false, error: '内置仓库不能删除', repos: listRepos() }
  }
  const custom = readCustomRepos().filter((r) => r.repo !== repo)
  writeCustomRepos(custom)
  return { ok: true, repos: listRepos() }
}

/** 下载文本（带超时） */
async function fetchText(url: string, timeout = 12000): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        // GitHub raw 需要 UA，否则可能 403
        'User-Agent': 'BiliDesktop-PluginMarket',
        Accept: 'text/plain, application/json, */*'
      }
    })
    if (!res.ok) throw new BiliApiError(res.status, `HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

/** 尝试多个分支名：main / master */
async function fetchFromRepo(repo: string, path: string): Promise<string> {
  let lastErr: unknown = null
  for (const branch of ['main', 'master']) {
    const url = `https://raw.githubusercontent.com/${repo}/${branch}/${path}`
    try {
      return await fetchText(url)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('无法访问仓库')
}

/**
 * 拉取某个仓库的插件清单。
 *
 * 约定：仓库根目录下 `plugins/index.json`，内容为 MarketPlugin[]。
 * 也兼容直接在根目录放 `index.json`。
 */
export async function fetchRepoPlugins(
  repo: string
): Promise<{ ok: boolean; error?: string; plugins: MarketPlugin[] }> {
  const candidates = ['plugins/index.json', 'index.json']
  let lastErr: unknown = null

  for (const path of candidates) {
    try {
      const text = await fetchFromRepo(repo, path)
      const parsed = JSON.parse(text) as unknown
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed as { plugins?: unknown })?.plugins
      if (!Array.isArray(arr)) continue

      const installed = readInstalledVersions()
      const plugins: MarketPlugin[] = arr
        .filter(
          (p): p is MarketPlugin =>
            typeof p?.id === 'string' && typeof p?.name === 'string' && p.id.length > 0
        )
        .map((p) => ({
          ...p,
          repo,
          installed: Boolean(installed[p.id]),
          installedVersion: installed[p.id]
        }))
      return { ok: true, plugins }
    } catch (err) {
      lastErr = err
    }
  }

  return {
    ok: false,
    error: `无法读取仓库清单（${(lastErr as Error)?.message || '未知错误'}）。该仓库可能不是插件仓库。`,
    plugins: []
  }
}

/** 读取已安装插件的版本（id → version） */
function readInstalledVersions(): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const root = join(app.getPath('userData'), 'plugins')
    if (!existsSync(root)) return out
    for (const name of readdirSync(root)) {
      const mp = join(root, name, 'plugin.json')
      if (!existsSync(mp)) continue
      try {
        const m = JSON.parse(readFileSync(mp, 'utf-8')) as { id?: string; version?: string }
        if (m.id) out[m.id] = m.version ?? ''
      } catch {
        /* 单个插件清单坏了不影响其他 */
      }
    }
  } catch {
    /* ignore */
  }
  return out
}

/**
 * 从仓库安装插件。
 *
 * 步骤：
 *   1. 拉 plugins/<id>/plugin.json 确认存在
 *   2. 拉该目录下所有文件（清单里的 files 字段；没有就按约定拉
 *      plugin.json + index.js + README.md）
 *   3. 写到临时目录，再走 importPluginFromDir 复用已有的校验/复制逻辑
 */
export async function installPluginFromRepo(
  repo: string,
  pluginId: string
): Promise<{ ok: boolean; error?: string; id?: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return { ok: false, error: '仓库格式不正确' }
  if (!/^[\w.-]+$/.test(pluginId)) return { ok: false, error: '插件 id 格式不正确' }

  const basePath = `plugins/${pluginId}`
  let manifestRaw: string
  try {
    manifestRaw = await fetchFromRepo(repo, `${basePath}/plugin.json`)
  } catch {
    return { ok: false, error: '仓库里找不到该插件的 plugin.json' }
  }

  let manifest: { id?: string; main?: string; files?: string[] }
  try {
    manifest = JSON.parse(manifestRaw)
  } catch {
    return { ok: false, error: 'plugin.json 不是合法 JSON' }
  }

  /* 需要下载的文件列表：
   * 清单里显式声明 files 就用它，否则按常见约定兜底。 */
  const files = Array.isArray(manifest.files) && manifest.files.length > 0
    ? manifest.files
    : ['plugin.json', manifest.main || 'index.js', 'README.md']

  const tmpDir = join(app.getPath('temp'), `bili-plugin-${Date.now()}`)
  try {
    mkdirSync(tmpDir, { recursive: true })
    let okCount = 0
    for (const f of files) {
      // 防目录穿越
      if (f.includes('..') || f.startsWith('/') || f.startsWith('\\')) continue
      try {
        const content = await fetchFromRepo(repo, `${basePath}/${f}`)
        const dest = join(tmpDir, f)
        mkdirSync(join(dest, '..'), { recursive: true })
        writeFileSync(dest, content, 'utf-8')
        okCount++
      } catch {
        /* 可选文件（如 README）拉不到不影响安装 */
      }
    }
    if (okCount === 0) {
      rmSync(tmpDir, { recursive: true, force: true })
      return { ok: false, error: '下载插件文件失败' }
    }

    const res = importPluginFromDir(tmpDir)
    rmSync(tmpDir, { recursive: true, force: true })
    return res
  } catch (err) {
    rmSync(tmpDir, { recursive: true, force: true })
    return { ok: false, error: (err as Error).message }
  }
}
