/**
 * 登录弹窗：扫码登录 + 短信验证码登录（含极验）+ Cookie 粘贴（备用）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import { Spinner } from './ui'
import styles from './LoginModal.module.css'

type Tab = 'qr' | 'sms' | 'cookie'

export function LoginModal({ onClose }: { onClose: () => void }): JSX.Element {
  const { refreshUser, toast } = useApp()
  const [tab, setTab] = useState<Tab>('qr')

  /** 官方登录窗口是否进行中 */
  const [webLoginBusy, setWebLoginBusy] = useState(false)

  // 扫码状态
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [qrStatus, setQrStatus] = useState<'loading' | 'pending' | 'scanned' | 'confirmed' | 'expired' | 'error'>(
    'loading'
  )
  const [errorMsg, setErrorMsg] = useState('')
  const [qrcodeKey, setQrcodeKey] = useState('')
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)

  // Cookie 状态
  const [cookieText, setCookieText] = useState('')
  const [cookieBusy, setCookieBusy] = useState(false)

  // 短信登录状态

  const stopPolling = useCallback((): void => {
    if (pollTimer.current) {
      clearInterval(pollTimer.current)
      pollTimer.current = null
    }
  }, [])

  /** 创建二维码 */
  const createQr = useCallback(async (): Promise<void> => {
    stopPolling()
    setQrStatus('loading')
    setErrorMsg('')
    try {
      const state = unwrap(await window.bili.login.qrCreate())
      setQrcodeKey(state.qrcodeKey)
      // 用第三方二维码服务渲染（离线时退回提示）
      const { default: QRCodeLib } = await import('../lib/qrcode')
      const dataUrl = await QRCodeLib.toDataURL(state.url, { size: 220 })
      setQrDataUrl(dataUrl)
      setQrStatus('pending')
    } catch (err) {
      setQrStatus('error')
      setErrorMsg((err as Error).message)
    }
  }, [stopPolling])

  /** 轮询扫码结果 */
  useEffect(() => {
    if (tab !== 'qr' || !qrcodeKey || qrStatus === 'confirmed') return

    stopPolling()
    pollTimer.current = setInterval(async () => {
      try {
        const state = unwrap(await window.bili.login.qrPoll(qrcodeKey))
        if (state.status === 'scanned') {
          setQrStatus('scanned')
        } else if (state.status === 'confirmed') {
          stopPolling()
          setQrStatus('confirmed')
          await refreshUser()
          toast('登录成功', 'success')
          setTimeout(onClose, 700)
        } else if (state.status === 'expired') {
          stopPolling()
          setQrStatus('expired')
        }
      } catch {
        /* 轮询失败静默忽略，下次继续 */
      }
    }, 2000)

    return stopPolling
  }, [tab, qrcodeKey, qrStatus, refreshUser, toast, onClose, stopPolling])

  // 首次打开自动创建二维码
  useEffect(() => {
    if (tab === 'qr' && !qrcodeKey) void createQr()
  }, [tab, qrcodeKey, createQr])

  /** Cookie 登录 */
  const handleCookieLogin = async (): Promise<void> => {
    const text = cookieText.trim()
    if (!text) {
      toast('请先粘贴 Cookie', 'error')
      return
    }
    setCookieBusy(true)
    try {
      unwrap(await window.bili.login.setCookie(text))
      await refreshUser()
      toast('登录成功', 'success')
      onClose()
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setCookieBusy(false)
    }
  }

  /**
   * 打开 B 站官方登录窗口完成登录。
   *
   * 为什么不用我们自己的极验：实测它在这套 Electron 环境里跑不起来 ——
   * 资源全部 200 加载成功、gettype/get 接口也 200，但 .geetest_panel 的
   * computed style 是 position:static / height:0px，极验自己的 CSS 没生效，
   * 面板被压成 0 高；canvas 和验证图片都是 0；captcha 对象被混淆成只剩
   * 两个内部方法，appendTo/verify/show 全是 undefined；点击零网络请求。
   * 极验代码混淆过，没有可靠绕过办法。
   *
   * 改成在官方页面里登录：极验在 bilibili.com 自己的源下一切正常，
   * 用户可以用短信/密码/扫码任意方式。登录完成后主进程从那个窗口的
   * session 读出 SESSDATA 写进应用，再把用户信息回传。
   */
  const handleWebLogin = async (): Promise<void> => {
    if (webLoginBusy) return
    setWebLoginBusy(true)
    try {
      const info = unwrap(await window.bili.login.openWebLogin())
      await refreshUser()
      toast(`欢迎回来，${info.uname}`, 'success')
      onClose()
    } catch (err) {
      toast((err as Error).message || '登录未完成', 'error')
    } finally {
      setWebLoginBusy(false)
    }
  }

  const statusText: Record<typeof qrStatus, string> = {
    loading: '正在获取二维码…',
    pending: '请使用哔哩哔哩手机客户端扫码',
    scanned: '已扫码，请在手机上确认登录',
    confirmed: '登录成功！',
    expired: '二维码已失效',
    error: '获取失败'
  }

  return (
    <div className={styles.overlay} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal}>
        <button className={styles.close} onClick={onClose} title="关闭">
          ✕
        </button>

        <div className={styles.header}>
          <div className={styles.logoBox}>📺</div>
          <h2>登录哔哩哔哩</h2>
          <p className={styles.subtitle}>登录后可观看高清视频、同步收藏与历史</p>
        </div>

        <div className={styles.tabs}>
          <button
            className={`${styles.tab} ${tab === 'qr' ? styles.tabActive : ''}`}
            onClick={() => setTab('qr')}
          >
            扫码登录
          </button>
          <button
            className={`${styles.tab} ${tab === 'sms' ? styles.tabActive : ''}`}
            onClick={() => setTab('sms')}
          >
            短信登录
          </button>
          <button
            className={`${styles.tab} ${tab === 'cookie' ? styles.tabActive : ''}`}
            onClick={() => setTab('cookie')}
          >
            Cookie 登录
          </button>
        </div>

        {tab === 'qr' ? (
          <div className={styles.qrArea}>
            <div className={styles.qrFrame}>
              {qrStatus === 'loading' && (
                <div className={styles.qrLoading}>
                  <Spinner size={28} />
                </div>
              )}
              {qrDataUrl && qrStatus !== 'loading' && (
                <img src={qrDataUrl} alt="登录二维码" className={styles.qrImg} />
              )}
              {(qrStatus === 'expired' || qrStatus === 'error') && (
                <button className={styles.qrRefresh} onClick={createQr}>
                  <span>↻</span>
                  <span>{qrStatus === 'expired' ? '刷新二维码' : '重新获取'}</span>
                </button>
              )}
              {qrStatus === 'scanned' && (
                <div className={styles.qrMask}>
                  <span className={styles.checkIcon}>✓</span>
                  <span>已扫码</span>
                </div>
              )}
            </div>
            <div
              className={`${styles.statusText} ${qrStatus === 'scanned' || qrStatus === 'confirmed' ? styles.statusOk : ''} ${qrStatus === 'error' ? styles.statusErr : ''}`}
            >
              {qrStatus === 'error' ? errorMsg || '获取二维码失败' : statusText[qrStatus]}
            </div>
            <p className={styles.hint}>打开手机哔哩哔哩 → 我的 → 扫一扫</p>
          </div>
        ) : tab === 'sms' ? (
          /* 短信登录改为打开 B 站官方登录窗口。
           *
           * 原因：极验（人机验证）在我们自己的渲染进程里跑不起来。
           * 实测证据（CDP）：gt.js / fullpage.js / style CSS / sprite 全部 200 加载，
           * gettype.php 和 get.php 也 200，但 .geetest_panel 的 computed style 是
           * position:static、height:0px —— 极验自己的 CSS 完全没生效，面板被压成 0 高；
           * canvas 数量 0、验证图片 0；captcha 对象还被混淆成只剩两个内部方法，
           * appendTo/verify/show 全是 undefined；点「请完成验证」零网络请求零日志。
           *
           * 极验代码是混淆过的，没有可靠的绕过办法。最稳的是让 B 站官方页面
           * 在它自己的源下去跑极验 —— 那边一切都是官方配好的。登录完成后我们从
           * 那个窗口的 session 里读出 SESSDATA 等 cookie 写进应用。
           *
           * 这样短信登录、密码登录、扫码登录都能用，用户想用哪种都行。 */
          <div className={styles.smsArea}>
            <p className={styles.hint} style={{ marginBottom: 14, lineHeight: 1.7 }}>
              点击下方按钮会打开哔哩哔哩官方登录页，
              <br />
              你可以在里面用短信、密码或扫码任意方式登录。
            </p>
            <button
              className={styles.submitBtn}
              onClick={() => void handleWebLogin()}
              disabled={webLoginBusy}
            >
              {webLoginBusy ? '登录中…' : '打开官方登录页'}
            </button>
            <p className={styles.warning} style={{ marginTop: 12 }}>
              ⚠️ 登录窗口是哔哩哔哩官方页面，请放心输入账号密码。
            </p>
          </div>
        ) : (
          <div className={styles.cookieArea}>
            <ol className={styles.steps}>
              <li>在浏览器登录 bilibili.com</li>
              <li>按 F12 打开开发者工具 → Network 标签</li>
              <li>刷新页面，任选一个请求，复制 Request Headers 中的 Cookie</li>
              <li>粘贴到下方，需包含 SESSDATA 字段</li>
            </ol>
            <textarea
              className={styles.cookieInput}
              value={cookieText}
              onChange={(e) => setCookieText(e.target.value)}
              placeholder="SESSDATA=xxxxx; bili_jct=xxxxx; DedeUserID=xxxxx; ..."
              spellCheck={false}
            />
            <button className={styles.submitBtn} onClick={handleCookieLogin} disabled={cookieBusy}>
              {cookieBusy ? '验证中…' : '登录'}
            </button>
            <p className={styles.warning}>
              ⚠️ 请勿将 Cookie 分享给他人，它等同于你的账号凭据。
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
