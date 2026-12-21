import type { NativeInstance, NativeLogPage, NativePlayers } from './api/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { PanelIcon } from './PanelNote'

type Frame = { instance: NativeInstance; logs: NativeLogPage; players: NativePlayers | null; cpu_percent: number | null; rss_bytes: number | null }
const filters = { all: '全部', warn: '警告', error: '错误' } as const
type Filter = keyof typeof filters
function level(text: string) {
  // Trust the Minecraft log prefix over keywords in chat or command output.
  const prefix = text.match(/^\s*(?:\[[\d:. -]+\]\s*)?\[(?:[^\]]+\/)?(INFO|DEBUG|TRACE|WARN(?:ING)?|ERROR|SEVERE|FATAL)\]/i)
  const value = prefix?.[1] ?? text
  if (/\b(ERROR|SEVERE|FATAL)\b/i.test(value)) return 'error'
  if (/\bWARN(?:ING)?\b/i.test(value)) return 'warn'
  return 'info'
}

export function NativeConsole({ id, initialLogs, onFrame, onExpired }: { id: string; initialLogs?: NativeLogPage | null; onFrame: (frame: Frame) => void; onExpired: () => void }) {
  const logElement = useRef<HTMLPreElement>(null)
  const [connected, setConnected] = useState(false)
  const [paused, setPaused] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [lines, setLines] = useState(() => initialLogs?.lines ?? [])
  const [lost, setLost] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle')
  const callbacks = useRef({ onFrame, onExpired })
  callbacks.current = { onFrame, onExpired }
  const cursor = useRef({ epoch: initialLogs?.epoch ?? '', after: initialLogs?.next_cursor ?? 0 })
  const pausedRef = useRef(false)
  const buffer = useRef(initialLogs?.lines ?? [])
  useEffect(() => {
    if (!initialLogs) return
    cursor.current = { epoch: initialLogs.epoch, after: initialLogs.next_cursor }
    buffer.current = initialLogs.lines
    if (!pausedRef.current) setLines(buffer.current)
  }, [initialLogs])
  useEffect(() => {
    let live = true, attempt = 0
    let socket: WebSocket, timer: number | undefined
    function connect() {
      if (!live) return
      const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const q = new URLSearchParams({ epoch: cursor.current.epoch, after: String(cursor.current.after) })
      const ws = new WebSocket(`${protocol}//${location.host}/api/v1/runtime/instances/${encodeURIComponent(id)}/console?${q}`)
      socket = ws
      ws.onopen = () => { if (live) { attempt = 0; setConnected(true); setLost(false) } }
      ws.onmessage = event => {
        if (!live) return
        try {
          const frame = JSON.parse(String(event.data)) as Frame
          callbacks.current.onFrame(frame)
          const logs = frame.logs
          const reset = logs.truncated || (cursor.current.epoch && cursor.current.epoch !== logs.epoch)
          cursor.current = { epoch: logs.epoch, after: logs.next_cursor }
          if (logs.truncated) setLost(true)
          if (reset || logs.lines.length) {
            buffer.current = [...(reset ? [] : buffer.current), ...logs.lines].slice(-1000)
            if (!pausedRef.current) setLines(buffer.current)
          }
        } catch { /* discard malformed frames */ }
      }
      ws.onclose = event => {
        if (!live) return
        setConnected(false)
        if (event.code === 4401) { callbacks.current.onExpired(); return }
        timer = window.setTimeout(connect, Math.min(15000, 500 * 2 ** Math.min(attempt++, 5)))
      }
      ws.onerror = () => ws.close()
    }
    connect()
    return () => { live = false; window.clearTimeout(timer); socket?.close() }
  }, [id])
  function toggle() {
    pausedRef.current = !paused
    setPaused(!paused)
    if (paused) setLines(buffer.current)
  }
  useEffect(() => {
    if (!paused) logElement.current?.scrollTo({ top: logElement.current.scrollHeight, behavior: 'auto' })
  }, [lines, paused, filter, query])

  const { matches, counts } = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const counts = { all: 0, warn: 0, error: 0 }
    const matches = []
    for (const line of lines) {
      if (needle && !line.text.toLowerCase().includes(needle)) continue
      const severity = level(line.text)
      counts.all++
      if (severity !== 'info') counts[severity]++
      if (filter === 'all' || filter === severity) matches.push({ ...line, severity })
    }
    return { matches, counts }
  }, [lines, query, filter])
  async function copyMatches() {
    try {
      await navigator.clipboard.writeText(matches.map(line => line.text).join('\n'))
      setCopy('done')
    } catch { setCopy('failed') }
  }
  useEffect(() => {
    if (copy === 'idle') return
    const timer = window.setTimeout(() => setCopy('idle'), 2200)
    return () => window.clearTimeout(timer)
  }, [copy])
  useEffect(() => setCopy('idle'), [query, filter])
  return <div className="native-console">
    <div className="console-toolbar">
      <span className={connected ? 'console-live' : 'console-offline'}>{connected ? '● 实时连接' : '○ 正在重连'}</span>
      <button className="secondary-button" onClick={toggle}>{paused ? '继续跟随' : '暂停跟随'}</button>
      <label className="console-search"><PanelIcon name="search" /><input type="search" aria-label="查找" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索日志" /></label>
    </div>
    <div className="console-toolbar">
      <div className="log-filters" role="group" aria-label="日志级别">
        {(Object.keys(filters) as Filter[]).map(key => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {filters[key]} <span>{counts[key]}</span>
        </button>)}
      </div>
      <button className="secondary-button copy-logs" onClick={copyMatches} disabled={!matches.length || copy === 'done'}>
        <PanelIcon name={copy === 'done' ? 'check' : 'copy'} /><span aria-live="polite">{copy === 'done' ? '已复制' : copy === 'failed' ? '复制失败，请手动复制' : '复制结果'}</span>
      </button>
    </div>
    {lost && <p className="muted" role="status">离线期间日志窗口已轮转，已从当前可用位置继续。</p>}
    <pre ref={logElement} className="runtime-logs" aria-live="off">{matches.length ? matches.map(line => <span className={`console-${line.severity}`} key={line.seq}>{line.text + '\n'}</span>) : lines.length ? <span className="muted">没有匹配的日志。 <button className="text-button" onClick={() => { setQuery(''); setFilter('all') }}>清除筛选</button></span> : '等待实例日志…'}</pre>
  </div>
}
