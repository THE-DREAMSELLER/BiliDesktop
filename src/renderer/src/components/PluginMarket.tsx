/**
 * 插件市场面板。
 *
 * 需求：内置插件太少、推荐也少，希望能推荐几个插件集合仓库，
 * 由用户自行选择，并支持在应用内直接下载安装。
 *
 * 结构：
 *   仓库选择（可添加/删除自定义仓库）
 *     ↓
 *   该仓库的插件列表（名称/版本/说明/作者）
 *     ↓
 *   点「安装」直接下载到本地 plugins 目录
 */
import { useCallback, useEffect, useState } from 'react'
import type { MarketPlugin, MarketRepo } from '../../../shared/plugin'
import { Spinner } from './ui'
import styles from './PluginMarket.module.css'

export function PluginMarket(): JSX.Element {
  const [repos, setRepos] = useState<MarketRepo[]>([])
  const [activeRepo, setActiveRepo] = useState('')
  const [plugins, setPlugins] = useState<MarketPlugin[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  /** 正在安装的插件 id */
  const [installing, setInstalling] = useState('')
  const [addInput, setAddInput] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [notice, setNotice] = useState('')

  const loadRepos = useCallback(async (): Promise<void> => {
    try {
      const r = await window.bili.plugins.repos()
      if (r.ok) {
        setRepos(r.data)
        setActiveRepo((cur) => cur || r.data[0]?.repo || '')
      }
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void loadRepos()
  }, [loadRepos])

  const loadPlugins = useCallback(async (repo: string): Promise<void> => {
    if (!repo) return
    setLoading(true)
    setError('')
    setPlugins([])
    try {
      const r = await window.bili.plugins.fetch(repo)
      if (r.ok && r.data.ok) setPlugins(r.data.plugins)
      else setError(r.ok ? (r.data.error ?? '读取失败') : r.error)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadPlugins(activeRepo)
  }, [activeRepo, loadPlugins])

  const install = useCallback(
    async (p: MarketPlugin): Promise<void> => {
      if (!p.repo) return
      setInstalling(p.id)
      setNotice('')
      try {
        const r = await window.bili.plugins.install(p.repo, p.id)
        if (r.ok && r.data.ok) {
          setNotice(`✅ ${p.name} 安装成功，去上方「已安装插件」里启用它`)
          setPlugins((list) =>
            list.map((it) =>
              it.id === p.id ? { ...it, installed: true, installedVersion: it.version } : it
            )
          )
        } else {
          setNotice(`❌ ${r.ok ? (r.data.error ?? '安装失败') : r.error}`)
        }
      } catch (err) {
        setNotice(`❌ ${(err as Error).message}`)
      } finally {
        setInstalling('')
      }
    },
    []
  )

  const addRepo = useCallback(async (): Promise<void> => {
    const input = addInput.trim()
    if (!input) return
    try {
      const r = await window.bili.plugins.addRepo(input)
      if (r.ok && r.data.ok) {
        setRepos(r.data.repos)
        setAddInput('')
        setShowAdd(false)
        setActiveRepo(input.match(/github\.com\/([\w.-]+\/[\w.-]+)/i)?.[1] ?? input)
      } else {
        setNotice(`❌ ${r.ok ? (r.data.error ?? '添加失败') : r.error}`)
      }
    } catch (err) {
      setNotice(`❌ ${(err as Error).message}`)
    }
  }, [addInput])

  const removeRepo = useCallback(
    async (repo: string): Promise<void> => {
      try {
        const r = await window.bili.plugins.removeRepo(repo)
        if (r.ok && r.data.ok) {
          setRepos(r.data.repos)
          if (activeRepo === repo) setActiveRepo(r.data.repos[0]?.repo ?? '')
        }
      } catch {
        /* ignore */
      }
    },
    [activeRepo]
  )

  return (
    <div className={styles.market}>
      <div className={styles.hint}>
        ⚠️ 插件会执行第三方代码，请只安装你信任来源的插件。安装后需在上方列表中启用。
      </div>

      {/* ---------- 仓库列表 ---------- */}
      <div className={styles.repoBar}>
        <span className={styles.repoBarLabel}>插件仓库</span>
        <div className={styles.repoChips}>
          {repos.map((r) => (
            <button
              key={r.repo}
              className={`${styles.repoChip} ${activeRepo === r.repo ? styles.repoChipOn : ''}`}
              onClick={() => setActiveRepo(r.repo)}
              title={r.description || r.repo}
            >
              {r.name}
              {!r.builtin && (
                <span
                  className={styles.repoRemove}
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation()
                    void removeRepo(r.repo)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation()
                      void removeRepo(r.repo)
                    }
                  }}
                  title="移除该仓库"
                >
                  ✕
                </span>
              )}
            </button>
          ))}
          <button className={styles.addRepoBtn} onClick={() => setShowAdd((v) => !v)}>
            + 添加仓库
          </button>
        </div>
      </div>

      {showAdd && (
        <div className={styles.addRow}>
          <input
            className={styles.addInput}
            placeholder="owner/repo 或 GitHub 仓库链接"
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void addRepo()
            }}
          />
          <button className={styles.addConfirm} onClick={() => void addRepo()}>
            添加
          </button>
        </div>
      )}

      {notice && <div className={styles.notice}>{notice}</div>}

      {/* ---------- 插件列表 ---------- */}
      {loading ? (
        <div className={styles.loadingBox}>
          <Spinner size={24} />
          <span>正在读取仓库…</span>
        </div>
      ) : error ? (
        <div className={styles.errorBox}>
          <span>{error}</span>
          <button className={styles.retryBtn} onClick={() => void loadPlugins(activeRepo)}>
            重试
          </button>
        </div>
      ) : plugins.length === 0 ? (
        <div className={styles.emptyBox}>
          <p>该仓库还没有收录插件。</p>
          <p className={styles.emptyHint}>
            想让你的插件出现在这里？在仓库根目录放一个{' '}
            <code>plugins/index.json</code>，按约定格式列出插件即可。
          </p>
        </div>
      ) : (
        <div className={styles.pluginList}>
          {plugins.map((p) => (
            <div key={p.id} className={styles.pluginItem}>
              <div className={styles.pluginHead}>
                <span className={styles.pluginName}>{p.name}</span>
                <span className={styles.pluginVer}>v{p.version}</span>
                {p.installed && <span className={styles.installedTag}>已安装</span>}
              </div>
              <p className={styles.pluginDesc}>{p.description}</p>
              <div className={styles.pluginFoot}>
                {p.author && <span className={styles.pluginAuthor}>by {p.author}</span>}
                {p.tags && p.tags.length > 0 && (
                  <div className={styles.tagRow}>
                    {p.tags.map((t) => (
                      <span key={t} className={styles.tag}>
                        {t}
                      </span>
                    ))}
                  </div>
                )}
                <button
                  className={styles.installBtn}
                  disabled={p.installed || installing === p.id}
                  onClick={() => void install(p)}
                >
                  {p.installed ? '已安装' : installing === p.id ? '安装中…' : '安装'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
