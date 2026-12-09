/**
 * Electron 实现的 Cookie 存储：桥接到 session.defaultSession.cookies。
 */
import { session } from 'electron'
import type { CookieRecord, CookieStore } from './cookie-store'

export class ElectronCookieStore implements CookieStore {
  async get(domain: string): Promise<CookieRecord[]> {
    const list = await session.defaultSession.cookies.get({ domain })
    return list.map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain ?? '',
      path: c.path ?? '/',
      secure: c.secure ?? false,
      httpOnly: c.httpOnly ?? false,
      expirationDate: c.expirationDate
    }))
  }

  async set(cookie: CookieRecord): Promise<void> {
    await session.defaultSession.cookies.set({
      url: `https://${cookie.domain.replace(/^\./, '')}`,
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path || '/',
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      ...(cookie.expirationDate ? { expirationDate: cookie.expirationDate } : {})
    })
  }

  async remove(domain: string, name: string): Promise<void> {
    const list = await this.get(domain)
    for (const c of list) {
      if (c.name === name) {
        await session.defaultSession.cookies.remove(
          `https://${domain.replace(/^\./, '')}${c.path}`,
          c.name
        )
      }
    }
  }

  async clear(): Promise<void> {
    const list = await this.get('bilibili.com')
    for (const c of list) {
      await this.remove('bilibili.com', c.name)
    }
  }

  async flush(): Promise<void> {
    await session.defaultSession.cookies.flushStore().catch(() => {})
  }
}
