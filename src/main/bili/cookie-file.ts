/**
 * 文件系统实现的 Cookie 存储（手机端后端服务用）。
 * Cookie 持久化到 JSON 文件，脱离 Electron。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import type { CookieRecord, CookieStore } from './cookie-store'

export class FileCookieStore implements CookieStore {
  private filePath: string
  private cookies: CookieRecord[] = []

  constructor(dir: string) {
    this.filePath = join(dir, 'cookies.json')
    if (!existsSync(dirname(this.filePath))) mkdirSync(dirname(this.filePath), { recursive: true })
    this.load()
  }

  private load(): void {
    try {
      if (existsSync(this.filePath)) {
        this.cookies = JSON.parse(readFileSync(this.filePath, 'utf-8'))
        if (!Array.isArray(this.cookies)) this.cookies = []
      }
    } catch {
      this.cookies = []
    }
  }

  private save(): void {
    try {
      writeFileSync(this.filePath, JSON.stringify(this.cookies, null, 2), 'utf-8')
    } catch {
      /* 忽略写盘失败 */
    }
  }

  async get(domain: string): Promise<CookieRecord[]> {
    // 匹配 domain 或其子域（如 .bilibili.com 匹配 bilibili.com）
    const base = domain.replace(/^\./, '')
    return this.cookies.filter((c) => {
      const cd = c.domain.replace(/^\./, '')
      return cd === base || cd.endsWith(`.${base}`)
    })
  }

  async set(cookie: CookieRecord): Promise<void> {
    const idx = this.cookies.findIndex(
      (c) => c.name === cookie.name && c.domain === cookie.domain
    )
    if (idx >= 0) this.cookies[idx] = cookie
    else this.cookies.push(cookie)
    this.save()
  }

  async remove(domain: string, name: string): Promise<void> {
    this.cookies = this.cookies.filter((c) => !(c.name === name && c.domain.includes(domain.replace(/^\./, ''))))
    this.save()
  }

  async clear(): Promise<void> {
    this.cookies = []
    this.save()
  }

  async flush(): Promise<void> {
    this.save()
  }
}
