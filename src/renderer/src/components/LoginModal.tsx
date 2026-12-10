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

  /** 拉取一组新的极验参数（gt/challenge） */
  const refreshCaptcha = useCallback(async (): Promise<void> => {
    try {
      const res = unwrap(await window.bili.login.captcha())
      setSmsCaptcha({ token: res.token, gt: res.gt, challenge: res.challenge })
      setSmsGeetest(null)
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }, [toast])

  /** 切换到短信登录时，获取极验参数 */
  useEffect(() => {
    if (tab !== 'sms' || smsCaptcha) return
    void refreshCaptcha()
  }, [tab, smsCaptcha, refreshCaptcha])

  /** 倒计时 */
  useEffect(() => {
    if (smsCountdown <= 0) return
    const t = setTimeout(() => setSmsCountdown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [smsCountdown])

  /** 发送短信验证码（需先通过极验） */
  const handleSendSms = async (): Promise<void> => {
    if (!smsTel || !smsCaptcha || !smsGeetest) {
      toast('请先完成人机验证', 'error')
      return
    }
    setSmsSendBusy(true)
    try {
      unwrap(await window.bili.login.smsSend({
        cid: smsCid,
        tel: smsTel,
        token: smsCaptcha.token,
        challenge: smsCaptcha.challenge,
        validate: smsGeetest.validate,
        seccode: smsGeetest.seccode
      }))
      toast('验证码已发送，请查收短信', 'success')
      setSmsCountdown(60)
    } catch (err) {
      toast((err as Error).message, 'error')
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
                disabled={smsSendBusy || smsCountdown > 0 || !smsTel}
              >
                {smsSendBusy ? '发送中…' : smsCountdown > 0 ? `${smsCountdown}s` : '获取验证码'}
              </button>
            </div>

            {/* 极验人机验证 */}
            {smsCaptcha && !smsGeetest && (
              <Geetest
                key={smsCaptcha.challenge}
                gt={smsCaptcha.gt}
                challenge={smsCaptcha.challenge}
                onSuccess={(r) => {
                  setSmsGeetest(r)
                  toast('验证通过', 'success')
                }}
                onError={(msg) => toast(msg, 'error')}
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
