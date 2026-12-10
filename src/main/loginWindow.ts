/**
 * 通过内置 BrowserWindow 打开 B 站官方登录页，完成登录后读 cookie。
 *
 * 为什么不用渲染进程里的极验 SDK：
 *
 * 我们自己在登录弹窗里加载极验，在这套 Electron 环境里根本跑不起来 ——
 * 实测（CDP 抓到的证据）：
 *   1. gt.js / fullpage.js / style_https.1.5.8.css / sprite.png 全部 200 加载成功
 *   2. gettype.php 返回 200 且 type=fullpage，get.php 也返回 200
 *   3. 但 .geetest_panel 的 computed style 是 position:static、height:0px
 *      —— 极验自己的 CSS 规则完全没生效，面板被压成 0 高
 *   4. canvas 数量 0、验证图片 0 —— 点选验证的图片区根本没生成
 *   5. captcha 对象被极验混淆成只有 $_CABR / $_CACk 两个内部方法，
 *      appendTo / verify / show 全是 undefined，调用静默失败
 *   6. 点击「请完成验证」后零网络请求、零日志 —— 说明点击处理函数没挂上
 *
 * 结论：极验 SDK 对我们这种「非标准嵌入环境」有兼容性问题，
 * 且它的内部实现被混淆，没有可靠的绕过办法。
 *
 * 最稳的方案是让 B 站自己的页面去跑极验 —— 在真实的 bilibili.com 源下，
 * 极验的一切都是官方配置好的，不会有兼容问题。登录成功后我们从
 * 这个窗口的 session 里读出 SESSDATA 等 cookie 写进应用即可。
 */
import { BrowserWindow, session } from 'electron'
import { getCookieStore } from './bili/cookie-store'
import { flushCookies, invalidateCookieCache } from './bili/http'

let loginWin: BrowserWindow | null = null
/** 正在进行中的登录流程（避免重复打开） */
let pendingResolve: ((ok: boolean) => void) | null = null

/**
 * 从指定 session 读取 B 站登录态 cookie。
 * 返回是否拿到了有效的 SESSDATA。
 */
async function readLoginCookies(sess: Electron.Session): Promise<Record<string, string> | null> {
  const cookies = await sess.cookies.get({ domain: '.bilibili.com' })
  const map: Record<string, string> = {}
  for (const c of cookies) map[c.name] = c.value
  if (!map.SESSDATA) return null
  return map
}

/** 把登录窗口拿到的 cookie 写进应用自己的 cookie store */
async function persistCookies(map: Record<string, string>): Promise<void> {
  const needed = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']
  const expireAt = Math.floor(Date.now() / 1000) + 180 * 24 * 3600
  const store = getCookieStore()
  for (const name of needed) {
    if (!map[name]) continue
    await store.set({
      name,
      value: map[name],
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      httpOnly: false,
      expirationDate: expireAt
    })
  }
  await flushCookies()
  invalidateCookieCache()
}

/**
 * 打开 B 站官方登录窗口。
 *
 * 用独立的 partition（persist:bili-login），避免和主窗口的 cookie 混在一起；
 * 登录成功读到 cookie 后把这个分区清掉。
 */
export function openBiliLoginWindow(parent?: BrowserWindow | null): Promise<boolean> {
  // 已经有窗口在开：直接复用
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus()
    return new Promise((resolve) => {
      pendingResolve = resolve
    })
  }

  return new Promise((resolve) => {
    pendingResolve = resolve

    const sess = session.fromPartition('persist:bili-login')
    /* 伪装成普通 Chrome：极验和 B 站风控会看 UA，
     * Electron 的默认 UA 里带 Electron/xx，容易被判定为异常客户端。 */
    sess.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    )

    loginWin = new BrowserWindow({
      /* 尺寸按 B 站登录页实际布局定：它最小可用宽度约 1000px，
       * 太窄会出现横向滚动条、二维码被裁。 */
      width: 1000,
      height: 760,
      parent: parent ?? undefined,
      modal: false,
      resizable: true,
      minimizable: true,
      maximizable: true,
      autoHideMenuBar: true,
      title: '登录哔哩哔哩',
      backgroundColor: '#ffffff',
      webPreferences: {
        partition: 'persist:bili-login',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })

    /* 登录成功后 B 站会跳到首页或带 SESSDATA 的回调页。
     * 这里不靠 URL 判断，而是每次导航结束后都读一次 cookie ——
     * 因为登录成功的时机和跳转目标都不固定。 */
    const check = async (): Promise<void> => {
      if (!loginWin || loginWin.isDestroyed()) return
      try {
        const map = await readLoginCookies(sess)
        if (!map) return
        await persistCookies(map)
        /* 清掉登录分区，下次登录是干净状态 */
        await sess.clearStorageData().catch(() => undefined)
        finish(true)
      } catch {
        /* 忽略，等下一次导航 */
      }
    }

    const finish = (ok: boolean): void => {
      const r = pendingResolve
      pendingResolve = null
      if (loginWin && !loginWin.isDestroyed()) {
        loginWin.removeAllListeners('closed')
        loginWin.close()
      }
      loginWin = null
      r?.(ok)
    }

    loginWin.webContents.on('did-finish-load', () => void check())
    loginWin.webContents.on('did-navigate', () => void check())
    loginWin.webContents.on('did-navigate-in-page', () => void check())

    /* 轮询兜底：有些登录成功是 XHR 完成的，不会触发导航事件。
     * 每 1.5 秒查一次 cookie，最多 5 分钟。 */
    const started = Date.now()
    const timer = setInterval(() => {
      if (!loginWin || loginWin.isDestroyed()) {
        clearInterval(timer)
        return
      }
      if (Date.now() - started > 5 * 60 * 1000) {
        clearInterval(timer)
        finish(false)
        return
      }
      void check()
    }, 1500)

    loginWin.on('closed', () => {
      clearInterval(timer)
      const r = pendingResolve
      pendingResolve = null
      loginWin = null
      r?.(false)
    })

    /* 直接打开登录页，用户在里面完成扫码/短信/密码登录都行 */
    void loginWin.loadURL('https://passport.bilibili.com/login')
  })
}

/** 关闭可能存在的登录窗口（应用退出时调用） */
export function closeBiliLoginWindow(): void {
  if (loginWin && !loginWin.isDestroyed()) loginWin.close()
  loginWin = null
  pendingResolve = null
}
