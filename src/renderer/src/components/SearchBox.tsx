/**
 * 顶部搜索框（带搜索历史 + 实时联想）。
 *
 * 交互设计：
 *   - 聚焦且无输入 → 展示搜索历史（可单条删除 / 全部清空）
 *   - 输入文字     → 防抖 250ms 请求联想词，展示高亮匹配
 *   - ↑/↓ 键       → 在候选中移动，Enter 选中，Esc 关闭
 *   - 点击外部     → 关闭面板
 *
 * 联想请求做了三层保护：
 *   1. 250ms 防抖（避免每个字符一次 IPC）
 *   2. 请求序号校验（快速输入时丢弃过期响应）
 *   3. 失败静默降级为空（联想是辅助功能，不能阻塞搜索）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  addSearchHistory,
  clearSearchHistory,
  getSearchHistory,
  removeSearchHistory
} from '../lib/searchHistory'
import styles from './Layout.module.css'

/** 把候选词按关键词拆成「前 / 匹配 / 后」三段用于高亮 */
function highlight(text: string, keyword: string): JSX.Element[] | string {
  const k = keyword.trim()
  if (!k) return text
  const idx = text.toLowerCase().indexOf(k.toLowerCase())
  if (idx < 0) return text
  return [
    <span key="pre">{text.slice(0, idx)}</span>,
    <span key="hit" className={styles.suggestHit}>
      {text.slice(idx, idx + k.length)}
    </span>,
    <span key="post">{text.slice(idx + k.length)}</span>
  ]
}

export function SearchBox(): JSX.Element {
  const [keyword, setKeyword] = useState('')
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<string[]>([])
  const [suggests, setSuggests] = useState<string[]>([])
  const [hotwords, setHotwords] = useState<string[]>([])
  /** 当前键盘高亮的候选下标，-1 表示未选中 */
  const [activeIdx, setActiveIdx] = useState(-1)
  const [loadingSuggest, setLoadingSuggest] = useState(false)

  const navigate = useNavigate()
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  /** 联想请求序号：只让最后一次请求的结果生效 */
  const seqRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hotLoadedRef = useRef(false)

  /** 当前面板展示的候选列表 */
  const candidates = keyword.trim() ? suggests : history

  /** 执行搜索 */
  const submit = useCallback(
    (text?: string): void => {
      const k = (text ?? keyword).trim()
      if (!k) return
      addSearchHistory(k)
      setHistory(getSearchHistory())
      setKeyword(k)
      setOpen(false)
      setActiveIdx(-1)
      inputRef.current?.blur()
      navigate(`/search?keyword=${encodeURIComponent(k)}`)
    },
    [keyword, navigate]
  )

  /** 聚焦：加载历史 + 热词 */
  const handleFocus = (): void => {
    setHistory(getSearchHistory())
    setOpen(true)
    if (!hotLoadedRef.current) {
      hotLoadedRef.current = true
      void window.bili
        .searchHotwords()
        .then((r) => {
          if (r.ok) setHotwords(r.data)
        })
        .catch(() => {
          /* 热词失败不影响使用 */
        })
    }
  }

  /** 输入变化：防抖请求联想 */
  const handleChange = (value: string): void => {
    setKeyword(value)
    setActiveIdx(-1)
    setOpen(true)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const k = value.trim()
    if (!k) {
      setSuggests([])
      setLoadingSuggest(false)
      return
    }
    setLoadingSuggest(true)
    debounceRef.current = setTimeout(() => {
      const seq = ++seqRef.current
      void window.bili
        .searchSuggest(k)
        .then((r) => {
          // 丢弃过期响应：期间用户又输入了新的字符
          if (seq !== seqRef.current) return
          setSuggests(r.ok ? r.data : [])
        })
        .catch(() => {
          if (seq === seqRef.current) setSuggests([])
        })
        .finally(() => {
          if (seq === seqRef.current) setLoadingSuggest(false)
        })
    }, 250)
  }

  /** 键盘导航 */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (activeIdx >= 0 && candidates[activeIdx]) submit(candidates[activeIdx])
      else submit()
      return
    }
    if (e.key === 'Escape') {
      setOpen(false)
      setActiveIdx(-1)
      inputRef.current?.blur()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) setOpen(true)
      if (candidates.length === 0) return
      setActiveIdx((i) => (i + 1) % candidates.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (candidates.length === 0) return
      setActiveIdx((i) => (i <= 0 ? candidates.length - 1 : i - 1))
    }
  }

  /** 点击外部关闭 */
  useEffect(() => {
    const onDocClick = (e: MouseEvent): void => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  /** 卸载时清理防抖定时器 */
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [])

  const showHistory = open && !keyword.trim() && history.length > 0
  const showSuggest = open && Boolean(keyword.trim()) && suggests.length > 0
  const showHot = open && !keyword.trim() && hotwords.length > 0

  return (
    <div className={styles.searchBoxWrap} ref={wrapRef}>
      <div className={`${styles.searchBox} ${open ? styles.searchBoxOpen : ''}`}>
        <input
          ref={inputRef}
          value={keyword}
          onChange={(e) => handleChange(e.target.value)}
          onFocus={handleFocus}
          onKeyDown={handleKeyDown}
          placeholder="搜索视频、UP主…"
          spellCheck={false}
          aria-label="搜索"
          autoComplete="off"
        />
        {keyword && (
          <button
            className={styles.searchClearBtn}
            onClick={() => {
              setKeyword('')
              setSuggests([])
              setActiveIdx(-1)
              inputRef.current?.focus()
            }}
            title="清空"
            aria-label="清空"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
        <button onClick={() => submit()} title="搜索" aria-label="搜索">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
        </button>
      </div>

      {/* 下拉面板 */}
      {open && (showHistory || showSuggest || showHot) && (
        <div className={styles.suggestPanel}>
          {/* 搜索历史 */}
          {showHistory && (
            <>
              <div className={styles.suggestHeader}>
                <span>搜索历史</span>
                <button
                  className={styles.suggestClearAll}
                  onClick={() => {
                    clearSearchHistory()
                    setHistory([])
                  }}
                >
                  清空
                </button>
              </div>
              {history.map((h, i) => (
                <div
                  key={h}
                  className={`${styles.suggestItem} ${activeIdx === i ? styles.suggestItemActive : ''}`}
                  onMouseEnter={() => setActiveIdx(i)}
                  onClick={() => submit(h)}
                >
                  <span className={styles.suggestIcon}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 7v5l3 2" />
                    </svg>
                  </span>
                  <span className={styles.suggestText}>{h}</span>
                  <button
                    className={styles.suggestDel}
                    onClick={(e) => {
                      e.stopPropagation()
                      removeSearchHistory(h)
                      setHistory(getSearchHistory())
                    }}
                    title="删除"
                    aria-label="删除该历史"
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                      <path d="M6 6l12 12M18 6L6 18" />
                    </svg>
                  </button>
                </div>
              ))}
            </>
          )}

          {/* 联想词 */}
          {showSuggest && (
            <>
              {loadingSuggest && suggests.length === 0 && (
                <div className={styles.suggestLoading}>正在联想…</div>
              )}
              {suggests.map((s, i) => (
                <div
                  key={s}
                  className={`${styles.suggestItem} ${activeIdx === i ? styles.suggestItemActive : ''}`}
                  onMouseEnter={() => setActiveIdx(i)}
                  onClick={() => submit(s)}
                >
                  <span className={styles.suggestIcon}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                      <circle cx="11" cy="11" r="7" />
                      <path d="M20 20l-3.5-3.5" />
                    </svg>
                  </span>
                  <span className={styles.suggestText}>{highlight(s, keyword)}</span>
                </div>
              ))}
            </>
          )}

          {/* 热词（无历史时兜底） */}
          {showHot && !showHistory && (
            <>
              <div className={styles.suggestHeader}>
                <span>热门搜索</span>
              </div>
              <div className={styles.hotWrap}>
                {hotwords.map((h) => (
                  <button key={h} className={styles.hotItem} onClick={() => submit(h)}>
                    {h}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
