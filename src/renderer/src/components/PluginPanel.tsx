/**
 * 插件管理面板（嵌在设置页）
 *
 * 功能：
 *   - 列出已安装插件，显示状态/版本/权限
 *   - 启用/停用、配置设置项、卸载
 *   - 从本地目录导入
 *   - 推荐插件仓库清单
 *   - 内置开发文档
 */
import { useCallback, useEffect, useState } from 'react'
import { useApp } from '../lib/context'
import { reloadPlugins } from '../lib/pluginRuntime'
import { RECOMMENDED_REPOS, PLUGIN_DEV_DOC } from '../lib/recommendedPlugins'
import { Spinner } from './ui'
import styles from './PluginPanel.module.css'
import type { PluginState } from '../../../shared/plugin'

function unwrap<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error)
  return r.data
}

const PERMISSION_LABEL: Record<string, string> = {
  video: '读取视频信息',
  danmaku: '读取弹幕',
  player: '控制播放',
  storage: '本地存储',
  toast: '显示提示',
  ui: '界面叠加'
}

export function PluginPanel(): JSX.Element {
  const { toast } = useApp()
  const [plugins, setPlugins] = useState<PluginState[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [showDoc, setShowDoc] = useState(false)
  const [showRepos, setShowRepos] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const list = unwrap(await window.bili.plugins.list())
      setPlugins(list)
    } catch (err) {
      toast((err as Error).message, 'error')
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const toggleEnabled = async (p: PluginState): Promise<void> => {
    try {
      unwrap(await window.bili.plugins.setEnabled(p.manifest.id, !p.enabled))
      await refresh()
      await reloadPlugins()
      toast(`${p.manifest.name} 已${p.enabled ? '停用' : '启用'}`, 'success')
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  const changeSetting = async (
    p: PluginState,
    key: string,
    value: boolean | string | number
  ): Promise<void> => {
    try {
      unwrap(await window.bili.plugins.setSetting(p.manifest.id, key, value))
      setPlugins((prev) =>
        prev.map((x) =>
          x.manifest.id === p.manifest.id ? { ...x, settings: { ...x.settings, [key]: value } } : x
        )
      )
      await reloadPlugins()
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  const doImport = async (): Promise<void> => {
    try {
      const res = unwrap(await window.bili.plugins.import())
      if (res.ok) {
        toast(`插件 ${res.id} 导入成功`, 'success')
        await refresh()
      } else if (res.error && res.error !== '已取消') {
        toast(res.error, 'error')
      }
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  const doRemove = async (p: PluginState): Promise<void> => {
    if (!window.confirm(`确定卸载「${p.manifest.name}」？插件目录会被删除。`)) return
    try {
      const res = unwrap(await window.bili.plugins.remove(p.manifest.id))
      if (res.ok) {
        toast('已卸载', 'success')
        await refresh()
        await reloadPlugins()
      } else {
        toast(res.error ?? '卸载失败', 'error')
      }
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  const openDir = async (): Promise<void> => {
    try {
      await window.bili.plugins.openDir()
    } catch (err) {
      toast((err as Error).message, 'error')
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <div className={styles.toolbarLeft}>
          <span className={styles.count}>{plugins.length} 个插件</span>
          <span className={styles.enabledCount}>
            已启用 {plugins.filter((p) => p.enabled).length}
          </span>
        </div>
        <div className={styles.toolbarRight}>
          <button className={styles.btn} onClick={() => void openDir()}>
            打开插件目录
          </button>
          <button className={styles.btn} onClick={() => void doImport()}>
            导入插件
          </button>
          <button className={styles.btnGhost} onClick={() => setShowDoc((v) => !v)}>
            {showDoc ? '收起文档' : '开发文档'}
          </button>
          <button className={styles.btnGhost} onClick={() => setShowRepos((v) => !v)}>
            {showRepos ? '收起推荐' : '推荐插件'}
          </button>
        </div>
      </div>

      {/* 安全提示 */}
      <div className={styles.warning}>
        ⚠️ 插件代码和主程序跑在同一个页面环境里，不是沙箱。请只安装来源可信的插件，导入前建议先看一眼插件源码。
      </div>

      {loading ? (
        <div className={styles.loading}>
          <Spinner />
        </div>
      ) : plugins.length === 0 ? (
        <div className={styles.empty}>
          还没有安装任何插件。点「导入插件」选择含 plugin.json 的目录，或查看「推荐插件」。
        </div>
      ) : (
        <div className={styles.list}>
          {plugins.map((p) => {
            const isOpen = expanded === p.manifest.id
            return (
              <div key={p.manifest.id} className={styles.card} data-error={Boolean(p.error)}>
                <div className={styles.cardHead}>
                  <div className={styles.cardMain}>
                    <div className={styles.nameRow}>
                      <span className={styles.name}>{p.manifest.name}</span>
                      <span className={styles.version}>v{p.manifest.version}</span>
                      {p.builtin && <span className={styles.builtinTag}>内置</span>}
                      {p.error && <span className={styles.errorTag}>异常</span>}
                      {p.enabled && !p.error && <span className={styles.onTag}>已启用</span>}
                    </div>
                    <div className={styles.desc}>{p.manifest.description || '（无说明）'}</div>
                    {p.manifest.author && (
                      <div className={styles.author}>作者：{p.manifest.author}</div>
                    )}
                    {p.error && <div className={styles.errorText}>{p.error}</div>}
                    {p.manifest.permissions.length > 0 && (
                      <div className={styles.perms}>
                        {p.manifest.permissions.map((perm) => (
                          <span key={perm} className={styles.perm}>
                            {PERMISSION_LABEL[perm] ?? perm}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className={styles.cardActions}>
                    <button
                      className={`${styles.switch} ${p.enabled ? styles.switchOn : ''}`}
                      onClick={() => void toggleEnabled(p)}
                      disabled={Boolean(p.error)}
                      title={p.enabled ? '点击停用' : '点击启用'}
                    >
                      <span className={styles.switchDot} />
                    </button>
                    {(p.manifest.settings?.length ?? 0) > 0 && (
                      <button
                        className={styles.iconBtn}
                        onClick={() => setExpanded(isOpen ? null : p.manifest.id)}
                        title="设置"
                      >
                        {isOpen ? '▲' : '⚙'}
                      </button>
                    )}
                    {!p.builtin && (
                      <button
                        className={styles.dangerBtn}
                        onClick={() => void doRemove(p)}
                        title="卸载"
                      >
                        卸载
                      </button>
                    )}
                  </div>
                </div>

                {isOpen && p.manifest.settings && (
                  <div className={styles.settings}>
                    {p.manifest.settings.map((s) => {
                      const val = p.settings[s.key]
                      return (
                        <div key={s.key} className={styles.settingRow}>
                          <div className={styles.settingLabel}>
                            <span>{s.label}</span>
                            {s.description && (
                              <span className={styles.settingDesc}>{s.description}</span>
                            )}
                          </div>
                          {s.type === 'boolean' && (
                            <button
                              className={`${styles.switch} ${val ? styles.switchOn : ''}`}
                              onClick={() => void changeSetting(p, s.key, !val)}
                            >
                              <span className={styles.switchDot} />
                            </button>
                          )}
                          {s.type === 'number' && (
                            <input
                              type="number"
                              className={styles.numberInput}
                              value={Number(val)}
                              min={s.min}
                              max={s.max}
                              step={s.step}
                              onChange={(e) =>
                                void changeSetting(p, s.key, Number(e.target.value))
                              }
                            />
                          )}
                          {s.type === 'string' && (
                            <input
                              type="text"
                              className={styles.textInput}
                              value={String(val)}
                              onChange={(e) => void changeSetting(p, s.key, e.target.value)}
                            />
                          )}
                          {s.type === 'select' && (
                            <select
                              className={styles.select}
                              value={String(val)}
                              onChange={(e) => void changeSetting(p, s.key, e.target.value)}
                            >
                              {(s.options ?? []).map((o) => (
                                <option key={String(o.value)} value={String(o.value)}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {showRepos && (
        <div className={styles.section}>
          <h4 className={styles.sectionTitle}>推荐插件与参考资源</h4>
          <p className={styles.sectionHint}>
            以下均为社区公开项目。标记为「参考」的需要自行改写成本项目的插件格式才能使用。
          </p>
          <div className={styles.repoList}>
            {RECOMMENDED_REPOS.map((r) => (
              <a
                key={r.url}
                className={styles.repo}
                href={r.url}
                target="_blank"
                rel="noreferrer"
              >
                <div className={styles.repoHead}>
                  <span className={styles.repoName}>{r.name}</span>
                  <span className={styles.repoKind} data-kind={r.kind}>
                    {r.kind === 'plugin' ? '可直接安装' : r.kind === 'reference' ? '参考实现' : '工具'}
                  </span>
                  {r.parachute && <span className={styles.repoTag}>跳伞</span>}
                </div>
                <div className={styles.repoDesc}>{r.desc}</div>
                {r.note && <div className={styles.repoNote}>{r.note}</div>}
                <div className={styles.repoUrl}>{r.url}</div>
              </a>
            ))}
          </div>
        </div>
      )}

      {showDoc && (
        <div className={styles.section}>
          <h4 className={styles.sectionTitle}>插件开发文档</h4>
          <pre className={styles.doc}>{PLUGIN_DEV_DOC}</pre>
        </div>
      )}
    </div>
  )
}
