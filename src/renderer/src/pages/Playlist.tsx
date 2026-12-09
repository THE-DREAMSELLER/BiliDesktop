/**
 * 播放列表页：把「稍后再看」组合成一个连续播放的播单。
 */
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DanmakuItem, PlayInfo, VideoCard } from '../../../shared/types'
import { Player } from '../components/Player'
import { EmptyState, ErrorState, Spinner } from '../components/ui'
import { useApp } from '../lib/context'
import { avatarUrl, formatDuration, formatRelativeTime, imageUrl, unwrap } from '../lib/format'
import styles from './Playlist.module.css'

export function PlaylistPage(): JSX.Element {
  const navigate = useNavigate()
  const { settings } = useApp()

  const [list, setList] = useState<VideoCard[]>([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [playInfo, setPlayInfo] = useState<PlayInfo | null>(null)
  const [danmaku, setDanmaku] = useState<DanmakuItem[]>([])
  const [cid, setCid] = useState(0)
  const [playLoading, setPlayLoading] = useState(false)
  const [playError, setPlayError] = useState('')

  const current = list[index]

  /* 载入稍后再看列表 */
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const res = unwrap(await window.bili.toView())
        if (!cancelled) setList(res)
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

  const goNext = useCallback((): void => {
    setIndex((i) => (i + 1 < list.length ? i + 1 : i))
  }, [list.length])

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

      <div className={styles.infoRow}>
        <div className={styles.titleArea}>
          <h2 className={styles.title}>{current.title}</h2>
          <div className={styles.meta}>
            <img src={avatarUrl(current.owner.face ?? '', 48)} alt="" />
            <span>{current.owner.name}</span>
            <span>{formatRelativeTime(current.pubdate)}</span>
          </div>
        </div>
        <button className={styles.backBtn} onClick={() => navigate(-1)}>
          ← 返回
        </button>
      </div>

      <div className={styles.body}>
        <aside className={styles.listPanel}>
          <div className={styles.listHead}>播单（{list.length}）</div>
          <div className={styles.listScroll}>
            {list.map((v, i) => (
              <button
                key={v.bvid}
                className={`${styles.listItem} ${i === index ? styles.listItemActive : ''}`}
                onClick={() => setIndex(i)}
              >
                <span className={styles.listIndex}>{i + 1}</span>
                <span className={styles.listTitle} title={v.title}>
                  {v.title}
                </span>
                <span className={styles.listDur}>{formatDuration(v.duration)}</span>
              </button>
            ))}
          </div>
        </aside>
      </div>
    </div>
  )
}