/**
 * Cookie 存储抽象层。
 *
 * 桌面端用 Electron session 存储 Cookie；手机端后端服务用 JSON 文件存储。
 * 通过这个接口，让 http.ts / user.ts 的业务逻辑不再直接依赖 Electron，
 * 从而可以被独立的 Node 后端服务复用。
 */

export interface CookieRecord {
  name: string
  value: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  expirationDate?: number
}

export interface CookieStore {
  /** 读取指定域的所有 Cookie */
  get(domain: string): Promise<CookieRecord[]>
  /** 写入/更新一个 Cookie */
  set(cookie: CookieRecord): Promise<void>
  /** 删除匹配 name 的 Cookie */
  remove(domain: string, name: string): Promise<void>
  /** 清空所有 Cookie */
  clear(): Promise<void>
  /** 持久化（文件存储用；Electron 是 flushStore） */
  flush(): Promise<void>
}

/**
 * 全局 Cookie 存储实例。
 * 桌面端在 app 启动时注入 Electron 实现；后端服务注入文件实现。
 */
let cookieStore: CookieStore | null = null

export function setCookieStore(store: CookieStore): void {
  cookieStore = store
}

export function getCookieStore(): CookieStore {
  if (!cookieStore) {
    throw new Error('CookieStore 未初始化：请先调用 setCookieStore()')
  }
  return cookieStore
}
