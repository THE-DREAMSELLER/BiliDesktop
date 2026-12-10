/**
 * 设置页：账号 / 外观 / 播放 / 弹幕 / 下载 / 窗口行为 / 屏蔽管理（黑名单）
 */
import { useCallback, useEffect, useState } from 'react'
import type { CacheSize, FfmpegStatus } from '../../../shared/types'
import { useApp } from '../lib/context'
import { avatarUrl, formatBytes, formatRelativeTime, unwrap } from '../lib/format'
import { clearPageCache } from '../lib/pageCache'
import { PluginPanel } from '../components/PluginPanel'
import { AboutPanel } from '../components/About'
import { PluginMarket } from '../components/PluginMarket'
import styles from './Settings.module.css'

export function SettingsPage(): JSX.Element {
  const { settings, updateSettings, toggleTheme, toast, user, openLogin } = useApp()
  const [keyword, setKeyword] = useState('')
  /** 退出登录二次确认 */
  const [logoutConfirm, setLogoutConfirm] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)

  /* ---------- 缓存管理 ----------
   * 进设置页时读一次大小；用户也可以手动刷新。
   * 不做定时轮询 —— 缓存不会自己暴涨，多一次轮询反而增加开销。 */
  const [cacheSize, setCacheSize] = useState<CacheSize | null>(null)
  const [cacheBusy, setCacheBusy] = useState(false)

  const refreshCacheSize = useCallback(async (): Promise<void> => {
    try {
      const r = await window.bili.cache.size()
      if (r.ok) setCacheSize(r.data)
    } catch {
      /* 读不到就保持 null，界面显示「读取中」 */
    }
  }, [])

  useEffect(() => {
    void refreshCacheSize()
  }, [refreshCacheSize])

  const handleClearCache = useCallback(async (): Promise<void> => {
    if (cacheBusy) return
    setCacheBusy(true)
    try {
      const r = await window.bili.cache.clear()
      if (r.ok) {
        setCacheSize(r.data)
        /* 渲染层的页面数据缓存也要清 —— 那是模块作用域的 Map，
         * 主进程够不着。不清的话，清完缓存回到首页还是旧列表。 */
        clearPageCache()
        toast('缓存已清理', 'success')
      } else {
        toast(r.error || '清理失败', 'error')
      }
    } catch (err) {
      toast((err as Error).message || '清理失败', 'error')
    } finally {
      setCacheBusy(false)
    }
  }, [cacheBusy, toast])

  /* ---------- ffmpeg 状态 ----------
   * 用户反馈「安装后不知道下载合并能不能用」，所以把真实探测结果展示出来，
   * 而不是写死一句「已内置」。 */
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null)
  const [ffmpegChecking, setFfmpegChecking] = useState(false)

  const refreshFfmpegStatus = useCallback(async (): Promise<void> => {
    setFfmpegChecking(true)
    try {
      const r = await window.bili.download.ffmpegStatus()
      if (r.ok) setFfmpegStatus(r.data)
    } catch {
      /* 保持 null，界面显示「检测中」 */
    } finally {
      setFfmpegChecking(false)
    }
  }, [])

  useEffect(() => {
    void refreshFfmpegStatus()
  }, [refreshFfmpegStatus])

  /** ffmpeg 来源的中文说明 */
  const ffmpegSourceLabel = (source: FfmpegStatus['source']): string => {
    switch (source) {
      case 'bundled':
        return '安装包内置'
      case 'custom':
        return '自定义路径'
      case 'path':
        return '系统 PATH'
      default:
        return '未找到'
    }
  }

  /** 执行退出登录 */
  const doLogout = async (): Promise<void> => {
    if (logoutBusy) return
    setLogoutBusy(true)
    try {
      const ok = unwrap(await window.bili.login.logout())
      if (ok) {
        toast('已退出登录', 'success')
        setLogoutConfirm(false)
      } else {
        toast('退出失败，请重试', 'error')
      }
    } catch (err) {
      toast((err as Error).message || '退出失败', 'error')
    } finally {
      setLogoutBusy(false)
    }
  }

  const blockedTids = settings.blockedTids ?? []
  const blockedKeywords = settings.blockedKeywords ?? []
  const blockedMids = settings.blockedMids ?? []
  const hiddenVideos = settings.hiddenVideos ?? []

  const addKeyword = (): void => {
    const k = keyword.trim()
    if (!k) return
    if (blockedKeywords.includes(k)) {
      toast('该关键词已在黑名单中', 'info')
      return
    }
    void updateSettings({ blockedKeywords: [...blockedKeywords, k] })
    setKeyword('')
    toast(`已添加关键词：${k}`, 'success')
  }

  const removeKeyword = (k: string): void => {
    void updateSettings({ blockedKeywords: blockedKeywords.filter((x) => x !== k) })
  }

  const removeTid = (id: string): void => {
    void updateSettings({ blockedTids: blockedTids.filter((t) => t.id !== id) })
  }

  const removeMid = (mid: number): void => {
    void updateSettings({ blockedMids: blockedMids.filter((m) => m.mid !== mid) })
  }

  const removeHidden = (bvid: string): void => {
    void updateSettings({ hiddenVideos: hiddenVideos.filter((v) => v.bvid !== bvid) })
  }

  const clearAll = (): void => {
    void updateSettings({ blockedTids: [], blockedKeywords: [], blockedMids: [], hiddenVideos: [] })
    toast('已清空全部屏蔽规则', 'success')
  }

  const totalRules =
    blockedTids.length + blockedKeywords.length + blockedMids.length + hiddenVideos.length

  return (
    <div className={styles.page}>
      <h1 className={styles.pageTitle}>设置</h1>

      {/* ---------- 账号 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>账号</h2>
        {user ? (
          <>
            <div className={styles.row}>
              <span className={styles.label}>当前账号</span>
              <div className={styles.accountInfo}>
                <img
                  className={styles.accountAvatar}
                  src={avatarUrl(user.face, 64)}
                  alt={user.uname}
                />
                <span className={styles.accountName}>{user.uname}</span>
                {user.level ? <span className={styles.accountLevel}>LV{user.level}</span> : null}
              </div>
            </div>
            <div className={styles.row}>
              <span className={styles.label}>退出登录</span>
              <div className={styles.accountActions}>
                {logoutConfirm ? (
                  <>
                    <span className={styles.accountWarn}>确定退出？需重新扫码登录</span>
                    <button
                      className={styles.dangerBtn}
                      disabled={logoutBusy}
                      onClick={() => void doLogout()}
                    >
                      {logoutBusy ? '退出中…' : '确认退出'}
                    </button>
                    <button className={styles.chip} onClick={() => setLogoutConfirm(false)}>
                      取消
                    </button>
                  </>
                ) : (
                  <button className={styles.logoutBtn} onClick={() => setLogoutConfirm(true)}>
                    退出登录
                  </button>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className={styles.row}>
            <span className={styles.label}>登录状态</span>
            <div className={styles.accountActions}>
              <span className={styles.accountWarn}>未登录</span>
              <button className={styles.loginBtn} onClick={() => openLogin()}>
                去登录
              </button>
            </div>
          </div>
        )}
      </section>

      {/* ---------- 外观 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>外观</h2>
        <div className={styles.row}>
          <span className={styles.label}>主题</span>
          <div className={styles.themeBtns}>
            {[
              { key: 'light', label: '浅色' },
              { key: 'dark', label: '深色' },
              { key: 'system', label: '跟随系统' }
            ].map((t) => (
              <button
                key={t.key}
                className={`${styles.chip} ${settings.theme === t.key ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ theme: t.key as 'light' | 'dark' | 'system' })}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>快速切换</span>
          <button className={styles.chip} onClick={toggleTheme}>
            切换深色/浅色
          </button>
        </div>
      </section>

      {/* ---------- 播放 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>播放</h2>
        <div className={styles.row}>
          <span className={styles.label}>默认清晰度</span>
          <div className={styles.themeBtns}>
            {[
              { q: 127, label: '最高' },
              { q: 120, label: '4K' },
              { q: 116, label: '1080P60' },
              { q: 112, label: '1080P+' },
              { q: 80, label: '1080P' },
              { q: 64, label: '720P' },
              { q: 32, label: '480P' },
              { q: 16, label: '360P' }
            ].map((o) => (
              <button
                key={o.q}
                className={`${styles.chip} ${settings.preferQuality === o.q ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ preferQuality: o.q })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>默认倍速</span>
          <div className={styles.themeBtns}>
            {[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((r) => (
              <button
                key={r}
                className={`${styles.chip} ${(settings.defaultRate ?? 1) === r ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ defaultRate: r })}
              >
                {r === 1 ? '1x 正常' : `${r}x`}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>默认音量</span>
          <input
            className={styles.range}
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.defaultVolume ?? 0.8}
            style={
              {
                '--fill': `${Math.round((settings.defaultVolume ?? 0.8) * 100)}%`
              } as React.CSSProperties
            }
            onChange={(e) => void updateSettings({ defaultVolume: Number(e.target.value) })}
          />
          <span className={styles.rangeVal}>
            {Math.round((settings.defaultVolume ?? 0.8) * 100)}%
          </span>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>播完自动连播</span>
          <button
            className={`${styles.switch} ${settings.autoNextEpisode !== false ? styles.switchOn : ''}`}
            onClick={() =>
              void updateSettings({ autoNextEpisode: settings.autoNextEpisode === false })
            }
            title="分P/合集视频播完后自动播放下一集"
          >
            <span className={styles.switchDot} />
          </button>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>默认开启弹幕</span>
          <button
            className={`${styles.switch} ${settings.danmakuEnabled ? styles.switchOn : ''}`}
            onClick={() => void updateSettings({ danmakuEnabled: !settings.danmakuEnabled })}
          >
            <span className={styles.switchDot} />
          </button>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>进度条缩略图</span>
          <button
            className={`${styles.switch} ${settings.showProgressThumbnail !== false ? styles.switchOn : ''}`}
            onClick={() =>
              void updateSettings({ showProgressThumbnail: settings.showProgressThumbnail === false })
            }
          >
            <span className={styles.switchDot} />
          </button>
        </div>
      </section>

      {/* ---------- 弹幕 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>弹幕</h2>
        <div className={styles.row}>
          <span className={styles.label}>显示区域</span>
          <div className={styles.themeBtns}>
            {[
              { v: 0.25, label: '1/4 屏' },
              { v: 0.5, label: '半屏' },
              { v: 0.75, label: '3/4 屏' },
              { v: 1, label: '全屏' }
            ].map((o) => (
              <button
                key={o.v}
                className={`${styles.chip} ${(settings.danmakuArea ?? 0.75) === o.v ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ danmakuArea: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>字号</span>
          <div className={styles.themeBtns}>
            {[
              { v: 0.7, label: '超小' },
              { v: 0.85, label: '小' },
              { v: 1, label: '中' },
              { v: 1.2, label: '大' },
              { v: 1.5, label: '超大' }
            ].map((o) => (
              <button
                key={o.v}
                className={`${styles.chip} ${(settings.danmakuFontScale ?? 1) === o.v ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ danmakuFontScale: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>不透明度</span>
          <input
            className={styles.range}
            type="range"
            min={0.2}
            max={1}
            step={0.05}
            value={settings.danmakuOpacity}
            style={
              {
                /* 注意这里要把 0.2~1 映射到 0~100%，
                 * 否则滑块在最小位置时轨道已经填了 20% */
                '--fill': `${Math.round(((settings.danmakuOpacity - 0.2) / 0.8) * 100)}%`
              } as React.CSSProperties
            }
            onChange={(e) => void updateSettings({ danmakuOpacity: Number(e.target.value) })}
          />
          <span className={styles.rangeVal}>{Math.round(settings.danmakuOpacity * 100)}%</span>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>速度</span>
          <div className={styles.themeBtns}>
            {[
              { v: 0.75, label: '慢' },
              { v: 1, label: '正常' },
              { v: 1.25, label: '快' },
              { v: 1.5, label: '极快' }
            ].map((o) => (
              <button
                key={o.v}
                className={`${styles.chip} ${(settings.danmakuSpeed ?? 1) === o.v ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ danmakuSpeed: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ---------- 缓存 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>缓存</h2>
        <div className={styles.row}>
          <span className={styles.label}>已占用</span>
          <code className={styles.path}>
            {cacheSize === null ? '读取中…' : cacheSize.total > 0 ? formatBytes(cacheSize.total) : '暂无缓存'}
          </code>
          <button
            className={styles.chip}
            onClick={() => void refreshCacheSize()}
            disabled={cacheBusy}
          >
            刷新
          </button>
          <button
            className={`${styles.chip} ${cacheBusy ? styles.chipBusy : ''}`}
            onClick={() => void handleClearCache()}
            disabled={cacheBusy}
          >
            {cacheBusy ? '清理中…' : '清理缓存'}
          </button>
        </div>
        <p className={styles.hintText}>
          缓存包括封面图、头像等图片数据。<strong>清理不会退出登录</strong>
          ，也不影响你的设置和观看记录。
        </p>
      </section>

      {/* ---------- 下载 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>下载</h2>
        <div className={styles.row}>
          <span className={styles.label}>下载目录</span>
          <code className={styles.path}>{settings.downloadDir || '（默认）'}</code>
          <button
            className={styles.chip}
            onClick={async () => {
              try {
                const dir = unwrap(await window.bili.settings.pickDir())
                if (dir) toast('下载目录已更新', 'success')
              } catch (err) {
                toast((err as Error).message, 'error')
              }
            }}
          >
            更改
          </button>
        </div>
        {/* ffmpeg 状态：不再写死「已内置」，而是真实探测后展示 */}
        <div className={styles.row}>
          <span className={styles.label}>ffmpeg</span>
          <code className={styles.path}>
            {ffmpegStatus === null
              ? '检测中…'
              : ffmpegStatus.available
                ? `${ffmpegStatus.version || '已就绪'} · ${ffmpegSourceLabel(ffmpegStatus.source)}`
                : '未找到（下载将无法合并音视频）'}
          </code>
          <button className={styles.chip} onClick={() => void refreshFfmpegStatus()} disabled={ffmpegChecking}>
            {ffmpegChecking ? '检测中…' : '重新检测'}
          </button>
        </div>
        <p className={styles.hintText}>
          {ffmpegStatus?.available
            ? '音视频合并已就绪，下载高清视频会自动合并为 MP4。'
            : '缺少 ffmpeg 时只能保存分离的音视频文件。安装版已内置，若显示未找到请重新安装。'}
        </p>
      </section>

      {/* ---------- 插件 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>插件</h2>
        <p className={styles.hintText} style={{ marginBottom: 14 }}>
          插件可以扩展播放器能力（如自动跳伞）。插件拿不到系统文件能力，但能访问页面环境，请只安装可信来源的插件。
        </p>
        <PluginPanel />
      </section>

      {/* ---------- 插件市场 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>插件市场</h2>
        <p className={styles.hintText} style={{ marginBottom: 14 }}>
          从社区仓库在线挑选并安装插件。支持添加任意 GitHub 仓库（需符合插件清单约定）。
        </p>
        <PluginMarket />
      </section>

      {/* ---------- 关于 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>关于</h2>
        <AboutPanel />
      </section>

      {/* ---------- 窗口与关闭行为 ---------- */}
      <section className={styles.card}>
        <h2 className={styles.cardTitle}>窗口与关闭行为</h2>
        <div className={styles.row}>
          <span className={styles.label}>关闭窗口时</span>
          <div className={styles.themeBtns}>
            {[
              { v: 'ask' as const, label: '每次询问' },
              { v: 'tray' as const, label: '最小化到托盘' },
              { v: 'quit' as const, label: '直接退出' }
            ].map((o) => (
              <button
                key={o.v}
                className={`${styles.chip} ${(settings.closeAction ?? 'ask') === o.v ? styles.chipActive : ''}`}
                onClick={() => void updateSettings({ closeAction: o.v })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <p className={styles.hintText}>
          {settings.closeAction === 'tray'
            ? '✅ 已记忆：点关闭按钮会直接最小化到系统托盘，可从托盘图标恢复。'
            : settings.closeAction === 'quit'
              ? '✅ 已记忆：点关闭按钮会直接退出程序。'
              : 'ℹ️ 每次点关闭都会弹出确认窗口（可勾选「记住我的选择」，之后不再询问）。'}
        </p>
        {settings.closeAction !== 'ask' && (
          <div className={styles.row}>
            <span className={styles.label}>重置为每次询问</span>
            <button className={styles.chip} onClick={() => void updateSettings({ closeAction: 'ask' })}>
              恢复询问
            </button>
          </div>
        )}
      </section>

      {/* ---------- 屏蔽管理 ---------- */}
      <section className={styles.card}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>屏蔽管理</h2>
          {totalRules > 0 && (
            <button className={styles.clearAllBtn} onClick={clearAll}>
              清空全部（{totalRules}）
            </button>
          )}
        </div>
        <p className={styles.hintText}>
          在任意视频卡片上右键即可「不感兴趣 / 屏蔽 UP / 屏蔽分区」。被屏蔽内容会在首页、分区、热门、搜索、刷视频中自动过滤。
        </p>

        {/* 分区 */}
        <div className={styles.blockGroup}>
          <div className={styles.blockTitle}>
            屏蔽的分区 <span className={styles.badgeNum}>{blockedTids.length}</span>
          </div>
          {blockedTids.length === 0 ? (
            <div className={styles.emptyText}>暂无</div>
          ) : (
            <div className={styles.chips}>
              {blockedTids.map((t) => (
                <button key={t.id} className={styles.removeChip} onClick={() => removeTid(t.id)} title="点击移除">
                  {t.name} <span className={styles.removeX}>✕</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 关键词 */}
        <div className={styles.blockGroup}>
          <div className={styles.blockTitle}>
            屏蔽的关键词/标签 <span className={styles.badgeNum}>{blockedKeywords.length}</span>
          </div>
          <div className={styles.addRow}>
            <input
              className={styles.input}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addKeyword()}
              placeholder="输入关键词，标题命中的视频将被隐藏"
            />
            <button className={styles.addBtn} onClick={addKeyword}>
              添加
            </button>
          </div>
          {blockedKeywords.length > 0 && (
            <div className={styles.chips}>
              {blockedKeywords.map((k) => (
                <button key={k} className={styles.removeChip} onClick={() => removeKeyword(k)} title="点击移除">
                  {k} <span className={styles.removeX}>✕</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* UP 主 */}
        <div className={styles.blockGroup}>
          <div className={styles.blockTitle}>
            屏蔽的 UP 主 <span className={styles.badgeNum}>{blockedMids.length}</span>
          </div>
          {blockedMids.length === 0 ? (
            <div className={styles.emptyText}>暂无</div>
          ) : (
            <div className={styles.chips}>
              {blockedMids.map((m) => (
                <button key={m.mid} className={styles.removeChip} onClick={() => removeMid(m.mid)} title="点击移除">
                  {m.name} <span className={styles.removeX}>✕</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 不感兴趣 */}
        <div className={styles.blockGroup}>
          <div className={styles.blockTitle}>
            不感兴趣的视频 <span className={styles.badgeNum}>{hiddenVideos.length}</span>
          </div>
          {hiddenVideos.length === 0 ? (
            <div className={styles.emptyText}>暂无</div>
          ) : (
            <div className={styles.videoList}>
              {hiddenVideos.map((v) => (
                <div key={v.bvid} className={styles.videoItem}>
                  <div className={styles.videoInfo}>
                    <div className={styles.videoTitle} title={v.title}>
                      {v.title}
                    </div>
                    <div className={styles.videoMeta}>
                      {v.bvid} · {formatRelativeTime(v.at)}
                    </div>
                  </div>
                  <button className={styles.restoreBtn} onClick={() => removeHidden(v.bvid)}>
                    恢复
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
