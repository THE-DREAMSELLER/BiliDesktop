import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './styles/global.css'

/**
 * 桌面端入口。
 *
 * B 站 API 全部由 preload 注入的 window.bili 提供（走主进程 IPC），
 * 因此这里无需任何环境判断，直接挂载应用。
 */
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
