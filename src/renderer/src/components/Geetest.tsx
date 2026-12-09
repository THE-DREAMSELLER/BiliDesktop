/**
 * 极验（geetest）人机验证码组件。
 *
 * 动态加载极验官方 JS SDK，渲染点选/滑块验证码，
 * 用户完成验证后回调 validate + seccode。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './Geetest.module.css'

interface Props {
  gt: string
  challenge: string
  /** 验证成功后回调 */
  onSuccess: (result: { validate: string; seccode: string }) => void
  /** 验证失败/关闭回调 */
  onError?: (msg: string) => void
}

declare global {
  interface Window {
    initGeetest?: (opts: unknown, cb: (captcha: GeetestCaptcha) => void) => void
  }
}

interface GeetestCaptcha {
  appendTo: (selector: string) => void
  onReady: (cb: () => void) => void
  onSuccess: (cb: () => void) => void
  onError: (cb: (err: unknown) => void) => void
  onClose: (cb: () => void) => void
  getValidate: () => { validate: string; geetest_challenge: string; geetest_seccode: string }
  destroy?: () => void
}

export function Geetest({ gt, challenge, onSuccess, onError }: Props): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const captchaRef = useRef<GeetestCaptcha | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadScript = useCallback((src: string): Promise<void> => {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[src="${src}"]`)
      if (existing) {
        resolve()
        return
      }
      const s = document.createElement('script')
      s.src = src
      s.async = true
      s.onload = () => resolve()
      s.onerror = () => reject(new Error('加载验证码脚本失败'))
      document.head.appendChild(s)
    })
  }, [])

  useEffect(() => {
    let cancelled = false

    const init = async (): Promise<void> => {
      try {
        // 极验 GT3 需要 gt.js（核心）+ click.js（点选类型）
        await loadScript('https://static.geetest.com/static/tools/gt.js')
        // B 站用的是点选（click）类型
        await loadScript(`https://static.geetest.com/static/js/geetest.0.0.0.js`)

        if (cancelled) return
        if (!window.initGeetest) {
          throw new Error('极验 SDK 未加载')
        }

        window.initGeetest(
          {
            gt,
            challenge,
            offline: false,
            new_captcha: true,
            product: 'bind',
            width: '100%'
          },
          (captcha) => {
            if (cancelled) return
            captchaRef.current = captcha
            setLoading(false)
            if (containerRef.current) {
              captcha.appendTo('#geetest-container')
            }
            captcha.onReady(() => {
              /* 就绪 */
            })
            captcha.onSuccess(() => {
              const r = captcha.getValidate()
              if (r && r.validate) {
                onSuccess({ validate: r.validate, seccode: r.geetest_seccode })
              } else {
                onError?.('验证结果为空')
              }
            })
            captcha.onError((err) => {
              onError?.(typeof err === 'string' ? err : '验证失败，请重试')
            })
            captcha.onClose(() => {
              onError?.('验证已关闭')
            })
          }
        )
      } catch (err) {
        if (!cancelled) {
          setError((err as Error).message)
          setLoading(false)
        }
      }
    }

    void init()
    return () => {
      cancelled = true
      captchaRef.current?.destroy?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gt, challenge])

  return (
    <div className={styles.wrap}>
      {loading && !error && <div className={styles.loading}>正在加载人机验证…</div>}
      {error && <div className={styles.error}>{error}</div>}
      <div ref={containerRef} id="geetest-container" className={styles.container} />
    </div>
  )
}
