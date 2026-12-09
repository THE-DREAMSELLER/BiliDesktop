import type { BiliDesktopApi } from './index'

declare global {
  interface Window {
    bili: BiliDesktopApi
  }
}
