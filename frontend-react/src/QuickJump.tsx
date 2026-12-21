import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, listNativeInstances, listServers } from './api/client'
import { PanelIcon, type IconName } from './PanelNote'
import { nativePath, nativeStatus, nativeTabs, statusText, type NativeTab } from './paths'

type Destination = { label: string; to: string; icon: IconName; detail: string; status?: string }

type Props = {
  pages: Destination[]
  tab: NativeTab
  onClose: () => void
  onExpired: () => void
}

export function QuickJump({ pages, tab, onClose, onExpired }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [instances, setInstances] = useState<Destination[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState<string[]>([])

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    input.current?.focus()
    return () => node.close()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setInstances([]); setLoading(true); setFailed([])
    // Append each source as it resolves so a slow node cannot delay or move a selected result.
    async function append<T,>(name: string, request: Promise<T[]>, destination: (row: T) => Destination) {
      try {
        const rows = (await request).map(destination)
        if (!signal.aborted) setInstances(previous => [...previous, ...rows])
      } catch (failure) {
        if (signal.aborted) return
        if (failure instanceof ApiError && failure.status === 401) { onExpired(); return }
        if (name === '原生实例' && failure instanceof ApiError && failure.status === 404) return
        setFailed(previous => [...previous, name])
      }
    }
    void Promise.all([
      append('原生实例', listNativeInstances(signal), row => ({
        label: row.name, to: nativePath(row.id, tab), icon: 'cube', status: nativeStatus(row.state),
        detail: `原生 · ${row.id} · ${row.port} · ${nativeTabs[tab]}`,
      })),
      append('节点实例', listServers(signal), row => ({
        label: row.name, to: `/servers/${row.id}`, icon: 'servers', status: statusText(row.last_status),
        detail: `MCSManager · ${row.remote_instance_id}`,
      })),
    ]).then(() => { if (!signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [tab, onExpired])

  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = (row: Destination) => {
    const text = `${row.label} ${row.detail} ${row.status ?? ''}`.toLowerCase()
    return terms.every(term => text.includes(term))
  }
  const shortcuts = query.trim() ? pages.filter(matches) : pages.slice(0, 3)
  const results = [...shortcuts, ...instances.filter(matches)]
  const active = Math.min(index, results.length - 1)
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])

  function go(row: Destination) {
    onClose()
    navigate(row.to)
  }
  return <dialog className="quick-jump" ref={dialog} aria-label="快速跳转" onCancel={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="jump-query">
      <PanelIcon name="search" />
      <input ref={input} role="combobox" aria-label="搜索页面或实例" aria-expanded="true" aria-controls="jump-list"
        aria-autocomplete="list" aria-activedescendant={active >= 0 ? `jump-${active}` : undefined}
        autoComplete="off" placeholder="搜索页面、实例名、ID 或端口" value={query}
        onChange={event => { setQuery(event.target.value); setIndex(0) }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !results.length) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setIndex((active + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            go(results[active])
          }
        }} />
      <button className="icon-button" aria-label="关闭快速跳转" onClick={onClose}><PanelIcon name="close" /></button>
    </div>
    <div className="jump-list" id="jump-list" role="listbox" aria-label="搜索结果">
      {results.map((row, i) => <div key={`${row.to}:${row.label}`}>
        {i === 0 && shortcuts.length > 0 && <p>{query.trim() ? '页面' : '快捷入口'}</p>}
        {i === shortcuts.length && <p>服务器实例</p>}
        <div id={`jump-${i}`} role="option" aria-selected={active === i} className="jump-result"
          onMouseDown={event => event.preventDefault()} onClick={() => go(row)}>
          <PanelIcon name={row.icon} />
          <div><strong>{row.label}</strong><small>{row.detail}</small></div>
          {row.status && <span className={row.status === '运行中' ? 'is-online' : ''}>{row.status}</span>}
          {active === i && <PanelIcon name="enter" />}
        </div>
      </div>)}
    </div>
    {loading && <p className="jump-message" role="status">正在读取实例…</p>}
    {failed.length > 0 && <p className="jump-message" role="alert">{failed.join('、')}读取失败，重新打开可重试。</p>}
    {!loading && !results.length && <div className="jump-message" role="status">没有匹配项。
      <button className="text-button" onClick={() => { setQuery(''); input.current?.focus() }}>清除搜索</button></div>}
    <footer><span><kbd>↑</kbd> <kbd>↓</kbd> 选择　<kbd>Enter</kbd> 打开　<kbd>Esc</kbd> 关闭</span>{results.length} 项</footer>
  </dialog>
}
