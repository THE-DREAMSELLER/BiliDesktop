/**
 * 播放列表页：把「稍后再看」组合成一个连续播放的播单。
 *
 * 布局参考 B 站网页版：播放器在左，播单在右，两者顶部对齐、高度协调。
 * 之前是播放器占满整行、播单塞在下方且固定 380px 宽，视觉上完全脱节 ——
 * 播单和视频区毫无关系，用户反馈「排版和视频区域不搭配」。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DanmakuItem, PlayInfo, VideoCard } from '../../../shared/types'
import { Player } from '../components/Player'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatDuration, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import styles from './Playlist.module.css'

/** 播放顺序 */
type PlayMode = 'sequential' | 'reverse' | 'shuffle'

const PLAY_MODE_LABEL: Record<PlayMode, string> = {
  sequential: '顺序播放',
  reverse: '倒序播放',
  shuffle: '随机播放'
}

/** 列表排序方式 */
type SortMode = 'default' | 'title' | 'duration' | 'pubdate'

const SORT_LABEL: Record<SortMode, string> = {
  default: '默认顺序',
  title: '按标题',
  duration: '按时长',
  pubdate: '按添加时间'
}

export function PlaylistPage(): JSX.Element {
  const navigate = useNavigate()
  const { settings } = useApp()

  /** 原始列表（接口返回顺序） */
  const [rawList, setRawList] = useState<VideoCard[]>([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [playInfo, setPlayInfo] = useState<PlayInfo | null>(null)
  const [danmaku, setDanmaku] = useState<DanmakuItem[]>([])
  const [cid, setCid] = useState(0)
  const [playLoading, setPlayLoading] = useState(false)
  const [playError, setPlayError] = useState('')

  /* ---------- 排序 / 播放顺序 ---------- */
  const [sortMode, setSortMode] = useState<SortMode>('default')
  const [playMode, setPlayMode] = useState<PlayMode>('sequential')
  /** 随机播放的索引序列；只在 shuffle 模式下有意义 */
  const shuffleOrderRef = useRef<number[]>([])

  /**
   * 排序后的列表。
   *
   * 排序只影响「显示顺序」和「上一集/下一集」的遍历顺序，
   * 不改变 index 的语义 —— index 始终指向当前 list 里的位置。
   */
  const list = useMemo(() => {
    const arr = [...rawList]
    switch (sortMode) {
      case 'title':
        arr.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
        break
      case 'duration':
        arr.sort((a, b) => a.duration - b.duration)
        break
      case 'pubdate':
        arr.sort((a, b) => b.pubdate - a.pubdate)
        break
      default:
        break // 保持接口顺序
    }
    return arr
  }, [rawList, sortMode])

  const current = list[index]

  /* 排序变化后，把 index 重新定位到当前播放的那个视频上，
   * 避免排序后画面和播单高亮项对不上。 */
  useEffect(() => {
    if (!current) return
    const at = list.findIndex((v) => v.bvid === current.bvid)
    if (at >= 0 && at !== index) setIndex(at)
    // 只在 list 变化时校正，不跟随 index 自身变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list])

  /* 载入稍后再看列表 */
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const res = unwrap(await window.bili.toView())
        if (!cancelled) setRawList(res)
      } catch (err) {
        if (!cancelled) setError((err as Error).message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /* 载入当前视频播放信息 */
  useEffect(() => {
    if (!current) return
    let cancelled = false
    setPlayLoading(true)
    setPlayError('')
    setPlayInfo(null)
    setDanmaku([])
    void (async () => {
      try {
        let targetCid = current.cid
        if (!targetCid) {
          const d = unwrap(await window.bili.detail(current.bvid))
          targetCid = d.cid
        }
        if (cancelled) return
        setCid(targetCid)
        const info = unwrap(
          await window.bili.playUrl({ bvid: current.bvid, cid: targetCid, quality: settings.preferQuality })
        )
        if (cancelled) return
        setPlayInfo(info)
        try {
          const dm = unwrap(
            await window.bili.danmaku({
              cid: targetCid,
              aid: current.aid,
              // 传时长让主进程精确计算分段数，避免"空段提前终止"导致弹幕缺失
              duration: current.duration
            })
          )
          if (!cancelled) setDanmaku(dm)
        } catch {
          /* 忽略弹幕失败 */
        }
      } catch (err) {
        if (!cancelled) setPlayError((err as Error).message)
      } finally {
        if (!cancelled) setPlayLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [current, settings.preferQuality])

  /**
   * 随机播放序列。
   *
   * 生成一次固定下来，这样「上一个/下一个」的遍历是稳定的 ——
   * 每次调用都重新洗牌会导致同一个视频反复出现或漏播。
   * 列表长度变化时重建。
   */
  useEffect(() => {
    const n = list.length
    const order = Array.from({ length: n }, (_, i) => i)
    // Fisher-Yates
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    shuffleOrderRef.current = order
  }, [list.length])

  /** 按当前播放顺序取下一个下标 */
  const nextIndex = useCallback((): number => {
    const n = list.length
    if (n === 0) return 0
    if (playMode === 'shuffle') {
      const order = shuffleOrderRef.current
      const at = order.indexOf(index)
      if (at < 0) return order[0] ?? 0
      return order[(at + 1) % n]
    }
    if (playMode === 'reverse') return index > 0 ? index - 1 : n - 1
    return index + 1 < n ? index + 1 : 0
  }, [index, list.length, playMode])

  /** 按当前播放顺序取上一个下标 */
  const prevIndex = useCallback((): number => {
    const n = list.length
    if (n === 0) return 0
    if (playMode === 'shuffle') {
      const order = shuffleOrderRef.current
      const at = order.indexOf(index)
      if (at < 0) return order[0] ?? 0
      return order[(at - 1 + n) % n]
    }
    if (playMode === 'reverse') return index + 1 < n ? index + 1 : 0
    return index > 0 ? index - 1 : n - 1
  }, [index, list.length, playMode])

  const goNext = useCallback((): void => {
    setIndex(nextIndex())
  }, [nextIndex])

  const goPrev = useCallback((): void => {
    setIndex(prevIndex())
  }, [prevIndex])

  if (loading) {
    return (
      <div className={styles.centerBox}>
        <Spinner size={30} />
      </div>
    )
  }

  if (error) return <ErrorState message={error} onRetry={() => navigate(0)} />

  if (list.length === 0) {
    return (
      <div className={styles.centerBox}>
        <EmptyState icon="🕐" title="稍后再看是空的" desc="先到视频页点「稍后再看」把视频加进来" />
      </div>
    )
  }

  return (
    <div className={styles.page}>
      {/* 顶部标题栏 */}
      <div className={styles.headBar}>
        <button className={styles.backBtn} onClick={() => navigate(-1)} title="返回">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          返回
        </button>
        <h2 className={styles.headTitle}>稍后再看</h2>
        <span className={styles.headCount}>共 {list.length} 个视频</span>
      </div>

      {/* 主体：播放器 + 右侧播单 */}
      <div className={styles.main}>
        <div className={styles.playerCol}>
          <div className={styles.playerWrap}>
            {playLoading && !playInfo && (
              <div className={styles.mask}>
                <Spinner size={32} />
              </div>
            )}
            {playInfo ? (
              <Player
                key={current.bvid}
                playInfo={playInfo}
                danmaku={danmaku}
                danmakuEnabled={settings.danmakuEnabled}
                danmakuOpacity={settings.danmakuOpacity}
                danmakuArea={settings.danmakuArea}
                danmakuFontScale={settings.danmakuFontScale}
                danmakuSpeed={settings.danmakuSpeed}
                poster={imageUrl(current.cover, 960)}
                videoBvid={current.bvid}
                videoCid={cid}
                videoAid={current.aid}
                onEnded={goNext}
              />
            ) : (
              !playLoading && (
                <div className={styles.playError}>
                  <div>⚠️</div>
                  <p>{playError || '无法获取播放地址'}</p>
                  <button onClick={goNext}>跳到下一个</button>
                </div>
              )
            )}
          </div>

          {/* 当前视频信息 + 上下集切换 */}
          <div className={styles.infoBar}>
            <div className={styles.titleArea}>
              <h1 className={styles.title} title={current.title}>
                {current.title}
              </h1>
              <div className={styles.meta}>
                <img src={avatarUrl(current.owner.face ?? '', 48)} alt="" loading="lazy"/>
                <span className={styles.metaName}>{current.owner.name}</span>
                <span className={styles.metaDot}>·</span>
                <span>{formatRelativeTime(current.pubdate)}</span>
              </div>
            </div>
            <div className={styles.navBtns}>
              <button className={styles.navBtn} onClick={goPrev} title="上一个">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
              <button className={styles.navBtn} onClick={goNext} title="下一个">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* 播单面板 */}
        <aside className={styles.listPanel}>
          <div className={styles.listHead}>
            <span className={styles.listHeadTitle}>播单</span>
            <span className={styles.listHeadCount}>{list.length}</span>
          </div>

          {/* 播放顺序 */}
          <div className={styles.ctrlRow}>
            <span className={styles.ctrlLabel}>播放</span>
            <div className={styles.segGroup}>
              {(Object.keys(PLAY_MODE_LABEL) as PlayMode[]).map((m) => (
                <button
                  key={m}
                  className={`${styles.segBtn} ${playMode === m ? styles.segBtnOn : ''}`}
                  onClick={() => setPlayMode(m)}
                  title={PLAY_MODE_LABEL[m]}
                >
                  {PLAY_MODE_LABEL[m].replace('播放', '')}
                </button>
              ))}
            </div>
          </div>

          {/* 列表排序 */}
          <div className={styles.ctrlRow}>
            <span className={styles.ctrlLabel}>排序</span>
            <select
              className={styles.sortSelect}
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
            >
              {(Object.keys(SORT_LABEL) as SortMode[]).map((m) => (
                <option key={m} value={m}>
                  {SORT_LABEL[m]}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.listScroll}>
            {list.map((v, i) => (
              <button
                key={v.bvid}
                className={`${styles.listItem} ${i === index ? styles.listItemActive : ''}`}
                onClick={() => setIndex(i)}
                title={v.title}
              >
                <span className={styles.listIndex}>{i + 1}</span>
                <span className={styles.listCover}>
                  <img src={imageUrl(v.cover, 160)} alt="" loading="lazy" />
                  <span className={styles.listDur}>{formatDuration(v.duration)}</span>
                </span>
                <span className={styles.listMeta}>
                  <span className={styles.listTitle}>{v.title}</span>
                  <span className={styles.listOwner}>{v.owner.name}</span>
                </span>
              </button>
            ))}
          </div>
        </aside>
      </div>
    </div>
  )
}
