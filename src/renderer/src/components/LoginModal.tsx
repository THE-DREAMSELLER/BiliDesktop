/**
 * 登录弹窗：扫码登录 + 短信验证码登录（含极验）+ Cookie 粘贴（备用）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '../lib/context'
import { unwrap } from '../lib/format'
import { Spinner } from './ui'
import { Geetest } from './Geetest'
import styles from './LoginModal.module.css'

type Tab = 'qr' | 'sms' | 'cookie'

export function LoginModal({ onClose }: { onClose: () => void }): JSX.Element {
  const { refreshUser, toast } = useApp()
  const [tab, setTab] = useState<Tab>('qr')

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
  const [smsTel, setSmsTel] = useState('')
  const [smsCid, setSmsCid] = useState('86')
  const [smsCode, setSmsCode] = useState('')
  const [smsCaptcha, setSmsCaptcha] = useState<{ token: string; gt: string; challenge: string } | null>(null)
  const [smsGeetest, setSmsGeetest] = useState<{ validate: string; seccode: string } | null>(null)
  const [smsBusy, setSmsBusy] = useState(false)
  const [smsSendBusy, setSmsSendBusy] = useState(false)
  const [smsCountdown, setSmsCountdown] = useState(0)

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

  /** 拉取一组新的极验参数（仅在 challenge 过期需要重试时调用） */
  const refreshCaptcha = useCallback(async (): Promise<void> => {
    try {
      const res = unwrap(await window.bili.login.captcha())
      setSmsCaptcha({ token: res.token, gt: res.gt, challenge: res.challenge })
      setSmsGeetest(null)
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }, [toast])

  /* 切走 tab 时清掉验证状态。
   *
   * 注意这里**不再**在切到短信 tab 时预取 challenge —— 见 handleSendSms 的说明，
   * 提前取会因过期导致点验证无反应。challenge 改为点击「获取验证码」时才取。 */
  useEffect(() => {
    if (tab !== 'sms') {
      setSmsCaptcha(null)
      setSmsGeetest(null)
    }
  }, [tab])

  /** 倒计时 */
  useEffect(() => {
    if (smsCountdown <= 0) return
    const t = setTimeout(() => setSmsCountdown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [smsCountdown])

  /**
   * 点「获取验证码」。
   *
   * 流程对齐 B 站官网：点击后**当场**取一组极验参数并弹出验证，
   * 用户验证通过后自动发短信（见 sendSmsWith）。
   *
   * 为什么不提前取：极验 challenge 一次性且只有约 1 分钟有效期。
   * 如果切到短信 tab 就取，用户填完手机号再点验证，challenge 早已过期，
   * 极验内部抛 `old challenge` —— 界面上就是「点了没反应」。
   * 改成点击时才取，拿到的永远是最新 challenge。
   */
  const handleSendSms = async (): Promise<void> => {
    if (!smsTel) {
      toast('请先填写手机号', 'error')
      return
    }
    if (smsCountdown > 0) return
    setSmsSendBusy(true)
    try {
      const res = unwrap(await window.bili.login.captcha())
      setSmsCaptcha({ token: res.token, gt: res.gt, challenge: res.challenge })
      setSmsGeetest(null)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setSmsSendBusy(false)
    }
  }

  /** 极验通过后真正发送短信 */
  const sendSmsWith = async (verified: { validate: string; seccode: string }): Promise<void> => {
    if (!smsTel || !smsCaptcha) return
    setSmsSendBusy(true)
    try {
      unwrap(
        await window.bili.login.smsSend({
          cid: smsCid,
          tel: smsTel,
          token: smsCaptcha.token,
          challenge: smsCaptcha.challenge,
          validate: verified.validate,
          seccode: verified.seccode
        })
      )
      toast('验证码已发送，请查收短信', 'success')
      setSmsCountdown(60)
    } catch (err) {
      toast((err as Error).message, 'error')
      /* 发送失败（多半是 challenge 过期）→ 收起面板，让用户重新点一次，
       * 下次点击会拿到新的 challenge。 */
      setSmsCaptcha(null)
      setSmsGeetest(null)
    } finally {
      setSmsSendBusy(false)
    }
  }

  /** 短信验证码登录 */
  const handleSmsLogin = async (): Promise<void> => {
    if (!smsTel || !smsCode || !smsCaptcha || !smsGeetest) {
      toast('请填写手机号、验证码并完成人机验证', 'error')
      return
    }
    setSmsBusy(true)
    try {
      const info = unwrap(await window.bili.login.smsLogin({
        cid: smsCid,
        tel: smsTel,
        code: smsCode,
        token: smsCaptcha.token,
        challenge: smsCaptcha.challenge,
        validate: smsGeetest.validate,
        seccode: smsGeetest.seccode
      }))
      await refreshUser()
      toast(`欢迎回来，${info.uname}`, 'success')
      onClose()
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setSmsBusy(false)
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
          <div className={styles.smsArea}>
            <div className={styles.smsRow}>
              <span className={styles.smsLabel}>+</span>
              <input
                className={styles.smsCid}
                value={smsCid}
                onChange={(e) => setSmsCid(e.target.value)}
                placeholder="86"
                maxLength={4}
              />
              <input
                className={styles.smsTel}
                value={smsTel}
                onChange={(e) => setSmsTel(e.target.value.replace(/\D/g, ''))}
                placeholder="手机号"
                inputMode="numeric"
                maxLength={11}
              />
            </div>

            <div className={styles.smsRow}>
              <input
                className={styles.smsCode}
                value={smsCode}
                onChange={(e) => setSmsCode(e.target.value.replace(/\D/g, ''))}
                placeholder="验证码"
                inputMode="numeric"
                maxLength={6}
              />
              <button
                className={styles.smsSendBtn}
                onClick={() => void handleSendSms()}
                disabled={smsSendBusy || smsCountdown > 0 || !smsTel || smsGeetest !== null}
              >
                {smsSendBusy ? '发送中…' : smsCountdown > 0 ? `${smsCountdown}s` : '获取验证码'}
              </button>
            </div>

            {/* 极验人机验证。
              *
              * 流程和 B 站官网一致：点「获取验证码」→ 这里弹出验证 →
              * 验证通过后**自动**发短信，用户不需要再点一次。
              *
              * 之前的实现是「先验证、验证完才能点获取验证码」，流程是反的：
              *   1. 用户切到短信 tab 就立刻拿 challenge，等他填完手机号
              *      challenge 早过期了（极验 challenge 只有约 1 分钟有效期）
              *   2. 所以点验证必然失败，表现就是「点了没反应」
              *   3. 而且用户看到「请先完成人机验证」时根本不知道该干嘛
              *
              * 现在 challenge 在**点击获取验证码的瞬间**才去取，
              * 拿到的必然是最新的，不会再有过期问题。 */}
            {smsCaptcha && smsGeetest === null && (
              <Geetest
                key={smsCaptcha.challenge}
                gt={smsCaptcha.gt}
                challenge={smsCaptcha.challenge}
                onSuccess={(r) => {
                  setSmsGeetest(r)
                  /* 验证通过后直接发短信 —— 官方就是一步完成，
                   * 不该让用户再点一次「获取验证码」。 */
                  void sendSmsWith(r)
                }}
                onError={(msg) => {
                  /* 用户关掉/失败验证：收起面板，回到「点获取验证码」状态，
                   * 让他能重新发起一次（同时会拿新的 challenge）。 */
                  setSmsCaptcha(null)
                  if (msg && !/关闭/.test(msg)) toast(msg, 'error')
                }}
                onNeedRefresh={() => void refreshCaptcha()}
              />
            )}
            {smsGeetest && <div className={styles.smsVerified}>✓ 人机验证已通过</div>}

            <button className={styles.submitBtn} onClick={() => void handleSmsLogin()} disabled={smsBusy || !smsGeetest}>
              {smsBusy ? '登录中…' : '登录'}
            </button>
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
