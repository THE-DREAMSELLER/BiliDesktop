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
  /** 主动弹出验证面板（bind 模式下不会自动显示） */
  show?: () => void
  /** 收起验证面板 */
  hide?: () => void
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
            /* 必须显式指定协议为 https。
             *
             * gt.js 内部是这样决定 API 地址的：
             *   if (userConfig.https) config.protocol = 'https://'
             *   else if (!userConfig.protocol) config.protocol = window.location.protocol + '//'
             *
             * 开发环境页面是 http://localhost:5173，拼出来是 http://api.geetest.com
             * 没问题；但**打包后是 file:// 协议**，拼出来就变成
             * file://api.geetest.com/gettype.php —— 必然 ERR_FILE_NOT_FOUND，
             * 表现就是 SDK 加载了、initGeetest 也是 function，但面板永远空着。
             * 这个 bug 只在安装版出现，dev 下测不出来。
             *
             * 显式传 protocol: 'https://' 让两种情况都走 https。
             * 顺带用 https 也更安全（极验支持 https，只是会按页面协议回退）。 */
            protocol: 'https://',
            /* 必须是 custom（内嵌）模式。
             *
             * 这里踩过两个坑：
             *   1. 原来写的是 product: 'bind'（绑定到按钮的模式）。
             *      这种模式下极验只在 document.body 上建一个
             *      position: fixed、display: none 的空面板，
             *      等绑定按钮点击才弹 —— 所以 appendTo 完全不生效，
             *      容器里永远是空的，界面上什么都看不到。
             *   2. 也不能用 'popup' / 'float'，这两个在这个
             *      fullpage 验证类型下 initGeetest 回调根本不触发。
             *
             * 只有 'custom' 会把验证面板真正渲染进 appendTo 指定的容器。
             * 实测：custom 下容器 innerHTML 有 3800+ 字符、6 个可见元素。 */
            product: 'custom',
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
              /* custom 模式下面板会自己渲染进容器，
               * 不需要手动 show()；这里保留一次兜底调用，
               * 万一某个版本仍需显式展示。 */
              if (cancelled) return
              try {
                captcha.show?.()
              } catch {
                /* 忽略：custom 模式下本来就已显示 */
              }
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
