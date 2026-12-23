import { useMemo, useRef, useState } from 'react'
import type { ResourceEntry } from './api/client'
import { PanelIcon } from './PanelNote'

export type CatalogItem = Pick<ResourceEntry, 'id' | 'name_zh' | 'name_en' | 'aliases' | 'icon'>
export const itemName = (item: CatalogItem) => item.name_zh || item.name_en || item.id
export const canGive = (item: CatalogItem) => item.id !== 'minecraft:air'
const pageSize = 24

function searchItems(items: readonly CatalogItem[], search: string, selected: string) {
  const query = search.trim().toLowerCase()
  const exact: CatalogItem[] = [], rest: CatalogItem[] = []
  for (const item of items) {
    if (!canGive(item)) continue
    if (!query) {
      if (item.id === selected) exact.push(item)
      else rest.push(item)
      continue
    }
    const fields = [item.id, item.id.split(':')[1], item.name_zh, item.name_en, ...(item.aliases ?? [])].map(s => s?.toLowerCase())
    if (fields.includes(query)) exact.push(item)
    else if (fields.some(s => s?.includes(query))) rest.push(item)
  }
  return exact.concat(rest)
}

export function ItemIcon({ src, alt = '' }: { src?: string; alt?: string }) {
  const [failed, setFailed] = useState(false)
  return src && !failed ? <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} /> : <PanelIcon name="cube" />
}

export function ItemCatalogPicker({ items, selected, iconFor, onPick, disabled }: {
  items: readonly CatalogItem[]; selected: string; iconFor: (item: CatalogItem) => string | undefined
  onPick: (id: string) => void; disabled: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const matches = useMemo(() => open ? searchItems(items, query, selected) : [], [open, items, query, selected])
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const current = Math.min(page, pages)
  function goTo(next: number) {
    setPage(next)
    if (grid.current) grid.current.scrollTop = 0
  }
  function show() {
    setQuery('')
    goTo(1)
    setOpen(true)
    dialog.current?.showModal()
    search.current?.focus()
  }
  return <>
    <button type="button" className="secondary-button ci-pick" aria-haspopup="dialog" disabled={disabled} onClick={show}><PanelIcon name="book" />从图鉴选择</button>
    <dialog className="ci-picker" ref={dialog} aria-label="选择基础物品" onClose={() => setOpen(false)}>
      <div className="ci-between">
        <h5><PanelIcon name="book" />选择基础物品</h5>
        <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}><PanelIcon name="close" />取消</button>
      </div>
      <label className="ci-picker-search"><PanelIcon name="search" />
        <input type="search" ref={search} aria-label="搜索物品" placeholder="中文名、英文名、ID 或别名" value={query} onChange={e => { setQuery(e.target.value); goTo(1) }} />
      </label>
      <div className="ci-item-grid" ref={grid}>
        {matches.slice((current - 1) * pageSize, current * pageSize).map(item => {
          const icon = iconFor(item)
          return <button type="button" key={item.id} aria-pressed={item.id === selected} disabled={disabled}
            title={[itemName(item), item.name_en, item.id].filter(Boolean).join(' · ')}
            onClick={() => { dialog.current?.close(); onPick(item.id) }}>
            <ItemIcon key={icon} src={icon} />
            <span>{itemName(item)}<code>{item.id.replace(/^minecraft:/, '')}</code></span>
          </button>
        })}
        {!matches.length && <div className="ci-empty">没有匹配的物品，请换个名称或 ID。</div>}
      </div>
      <div className="ci-between ci-pages">
        <button type="button" className="secondary-button" disabled={current <= 1} onClick={() => goTo(current - 1)}>上一页</button>
        <span aria-live="polite">{matches.length} 项 · {current} / {pages}</span>
        <button type="button" className="secondary-button" disabled={current >= pages} onClick={() => goTo(current + 1)}>下一页</button>
      </div>
    </dialog>
  </>
}
