import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
        /* ws 必须整体走 external，不能打包进来。
         *
         * 原因：ws 内部会 try/catch 地 require 两个可选原生加速模块
         * bufferutil / utf-8-validate。一旦被 rollup 打包，这些 require
         * 会被提升到模块顶层，抛错时机和 ws 预期的完全不同，结果就是
         * WebSocket 能 open 但认证包发不出去、随即 1006 断开（实测）。
         *
         * 走 external 后，运行时从 node_modules 直接 require('ws')，
         * 行为和独立 Electron 进程里完全一致。
         * 对应的，ws 已放进 package.json 的 dependencies，打包时会被带上。 */
        external: ['ws', 'bufferutil', 'utf-8-validate']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@': resolve(__dirname, 'src/renderer/src')
      }
    },
    plugins: [react()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') }
      }
    }
  }
})
