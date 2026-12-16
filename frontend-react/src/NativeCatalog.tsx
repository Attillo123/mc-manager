import { useEffect, useMemo, useState } from 'react'
import { getNativeCatalog, resourceIconUrl, type ResourceEntry, type ToolOptions } from './api/client'

const tabs = [
  ['items', '物品'], ['blocks', '方块'], ['biomes', '群系'], ['structures', '结构图鉴'], ['pois', '兴趣点'], ['effects', '效果'],
] as const
 type Category = typeof tabs[number][0]

export function NativeCatalog({ id, version, running, busy, canManage, onCommand, onError, onNotice }: {
  id: string; version?: string; running: boolean; busy: boolean; canManage: boolean
  onCommand: (command: string) => Promise<void>; onError: (message: string) => void; onNotice: (message: string) => void
}) {
  const [catalog, setCatalog] = useState<ToolOptions | null>(null)
  const [category, setCategory] = useState<Category>('items')
  const [query, setQuery] = useState('')
  const [player, setPlayer] = useState('')
  const [amount, setAmount] = useState('1')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setCatalog(null); setLoading(true)
    getNativeCatalog(id, controller.signal).then(setCatalog).catch(() => { if (!controller.signal.aborted) setCatalog(null) }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [id, version])
  const rows = useMemo(() => {
    const values = catalog?.[category] ?? []
    const needle = query.trim().toLocaleLowerCase()
    return values.filter(item => !needle || [item.id, item.name_zh, item.name_en, ...(item.aliases ?? [])].some(value => value.toLocaleLowerCase().includes(needle)))
  }, [catalog, category, query])
  async function invoke(command: string) {
    onError('')
    try { await onCommand(command); onNotice(`命令“${command}”已发送；请在实时控制台确认服务器回执。`) }
    catch (error) { onError(error instanceof Error ? error.message : '命令发送失败。') }
  }
  function action(item: ResourceEntry) {
    if (!canManage || busy || !running) return
    if (category === 'items') {
      if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) { onError('请填写有效的在线玩家名称（3–16 位）。'); return }
      const count = Number(amount)
      if (!Number.isInteger(count) || count < 1 || count > 64) { onError('数量需为 1–64 的整数。'); return }
      void invoke(`give ${player} ${item.id} ${count}`)
    } else if (category === 'biomes') void invoke(`locate biome ${item.id}`)
    else if (category === 'structures') void invoke(`locate structure ${item.id}`)
    else if (category === 'pois') void invoke(`locate poi ${item.id}`)
  }
  return <section className="detail-section native-catalog">
    <div className="runtime-section-heading"><div><h3>物品与世界图鉴</h3><p className="field-help">按实例版本 {catalog?.version ?? version ?? '未知'} 显示可用注册表。操作结果请在实时控制台确认。</p></div><span className="muted">{catalog?.available ? `${rows.length} 项` : ''}</span></div>
    <div className="native-catalog-tabs" role="tablist">{tabs.map(([key, label]) => <button type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} key={key} onClick={() => setCategory(key)}>{label}<span>{catalog?.[key]?.length ?? 0}</span></button>)}</div>
    <div className="catalog-filters"><label>搜索目录<input value={query} onChange={event => setQuery(event.target.value)} placeholder="名称、别名或注册表 ID" /></label>
      {category === 'items' && <><label>目标玩家<input value={player} onChange={event => setPlayer(event.target.value)} placeholder="在线玩家名称" maxLength={16} /></label><label>数量<input type="number" min="1" max="64" value={amount} onChange={event => setAmount(event.target.value)} /></label></>}
    </div>
    {!version && <p className="muted">此实例没有版本信息，无法匹配注册表。</p>}
    {loading && <p className="muted">正在读取版本目录…</p>}
    {!loading && !catalog?.available && <p className="muted">{catalog?.message ?? '目录不可用。'}</p>}
    {catalog?.available && <div className="native-resource-grid">{rows.map(item => <article className="native-resource-card" key={item.id}>
      {item.icon && <img src={resourceIconUrl(catalog.version ?? '', item.icon)} alt="" loading="lazy" />}
      <div className="native-resource-info"><strong>{item.name_zh || item.name_en || item.id}</strong><code>{item.id}</code><small>{item.name_en}{item.category && item.category !== 'uncategorized' ? ` · ${item.category}` : ''}</small></div>
      {['items','biomes','structures','pois'].includes(category) && <button type="button" className="secondary-button" disabled={!canManage || busy || !running} onClick={() => action(item)}>{category === 'items' ? '发放' : '定位'}</button>}
    </article>)}{rows.length === 0 && <p className="muted">没有匹配的目录项目。</p>}</div>}
  </section>
}
