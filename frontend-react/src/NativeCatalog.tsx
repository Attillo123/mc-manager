import { useMemo, useState } from 'react'
import { getNativeCatalog, resourceIconUrl, type ResourceEntry, locateNative, type LocationResult } from './api/client'

import { versionCache } from './versionCache'

// Some block states have no inventory entry. Only use related icons from this release.
const related: Record<string, string> = {
  attached_melon_stem: 'melon_seeds', melon_stem: 'melon_seeds', attached_pumpkin_stem: 'pumpkin_seeds', pumpkin_stem: 'pumpkin_seeds',
  bamboo_sapling: 'bamboo', beetroots: 'beetroot', big_dripleaf_stem: 'big_dripleaf', candle_cake: 'candle', carrots: 'carrot',
  cave_vines: 'glow_berries', cave_vines_plant: 'glow_berries', cocoa: 'cocoa_beans', kelp_plant: 'kelp', potatoes: 'potato',
  pitcher_crop: 'pitcher_pod', potted_azalea_bush: 'azalea', potted_flowering_azalea_bush: 'flowering_azalea',
  water: 'water_bucket', lava: 'lava_bucket', powder_snow: 'powder_snow_bucket', redstone_wire: 'redstone',
  sweet_berry_bush: 'sweet_berries', tall_seagrass: 'seagrass', torchflower_crop: 'torchflower_seeds', tripwire: 'string',
  twisting_vines_plant: 'twisting_vines', weeping_vines_plant: 'weeping_vines',
}

const useCatalog = versionCache(getNativeCatalog)
const failures = {
  not_found: '在搜索范围内未找到该目标。', invalid: '当前世界不支持该目标。',
  log_gap: '日志发生截断，无法确认本次定位。', timeout: '等待定位回执超时，可能仍在搜索。',
}
const tabs = [
  ['items', '物品'], ['blocks', '方块'], ['biomes', '群系'], ['structures', '结构图鉴'], ['pois', '兴趣点'], ['effects', '效果'],
] as const
type Category = typeof tabs[number][0]

export function NativeCatalog({ id, version, running, busy, canManage, onCommand, onError, onNotice }: {
  id: string; version?: string; running: boolean; busy: boolean; canManage: boolean
  onCommand: (command: string) => Promise<void>; onError: (message: string) => void; onNotice: (message: string) => void
}) {
  const { data: catalog, message, canRetry, reload } = useCatalog(id, version)
  const [locating, setLocating] = useState('')
  const [result, setResult] = useState<LocationResult>()
  const [status, setStatus] = useState('')
  const [category, setCategory] = useState<Category>('items')
  const [query, setQuery] = useState('')
  const [player, setPlayer] = useState('')
  const [amount, setAmount] = useState('1')
  async function locate(kind: 'biome' | 'structure' | 'poi', target: string) {
    setLocating(target); setStatus(''); setResult(undefined)
    try { setResult(await locateNative(id, kind, target)) }
    catch (error) { setStatus(`${target}：${error instanceof Error ? error.message : '定位失败'}`) }
    finally { setLocating('') }
  }
  const blocks = useMemo(() => {
    const icons = new Map(catalog?.items?.map(item => [item.id, item.icon]))
    return catalog?.blocks?.map(block => {
      const variant = block.id.replace(':potted_', ':').replace('_wall_', '_').replace(':wall_', ':').replace(/_candle_cake$/, '_candle')
      const other = block.id.startsWith('minecraft:') && related[block.id.slice(10)]
      const source = other ? `minecraft:${other}` : variant.replace(/:(?:water|lava|powder_snow)_cauldron$/, ':cauldron')
      const icon = block.icon || icons.get(block.id)
      return { ...block, icon: icon || icons.get(source), iconSource: !icon && source !== block.id ? source : undefined }
    })
  }, [catalog])
  const rows = useMemo(() => {
    const values = (category === 'blocks' ? blocks : catalog?.[category]) ?? []
    const needle = query.trim().toLocaleLowerCase()
    return values.filter(item => !needle || [item.id, item.name_zh, item.name_en, ...(item.aliases ?? [])].some(value => value.toLocaleLowerCase().includes(needle)))
  }, [catalog, blocks, category, query])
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
    } else if (category === 'biomes') void locate('biome', item.id)
    else if (category === 'structures') void locate('structure', item.id)
    else if (category === 'pois') void locate('poi', item.id)
  }
  return <section className="detail-section native-catalog">
    <div className="runtime-section-heading"><div><h3>物品与世界图鉴</h3><p className="field-help">按实例版本 {catalog?.version ?? version ?? '未知'} 显示可用注册表。</p></div><span className="muted">{catalog?.available ? `${rows.length} 项` : ''}</span></div>
    <div className="native-catalog-tabs" role="tablist">{tabs.map(([key, label]) => <button type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} key={key} onClick={() => { setCategory(key); setQuery('') }}>{label}<span>{catalog?.[key]?.length ?? 0}</span></button>)}</div>
    <div className="catalog-filters"><label>搜索目录<input value={query} onChange={event => setQuery(event.target.value)} placeholder="名称、别名或注册表 ID" /></label>
      {category === 'items' && <><label>目标玩家<input value={player} onChange={event => setPlayer(event.target.value)} placeholder="在线玩家名称" maxLength={16} /></label><label>数量<input type="number" min="1" max="64" value={amount} onChange={event => setAmount(event.target.value)} /></label></>}
    </div>
    {!catalog?.available && <p role="status">{message} {canRetry && <button className="secondary-button" onClick={reload}>重试</button>}</p>}
    {(locating || result || status) && <div className="locate-result" role="status">
      {locating && `正在定位 ${locating}…`}
      {result && <><code>{result.target}</code>{result.status === 'found' ? <>
        <strong>坐标：{result.coordinates}</strong><span>距离：{result.distance} 格</span>
        <button className="secondary-button" onClick={async () => {
          try { await navigator.clipboard.writeText(result.coordinates); setStatus('已复制坐标') }
          catch { setStatus('无法访问剪贴板，请手动复制坐标。') }
        }}>复制坐标</button></> : failures[result.status]}</>}
      {status}
    </div>}
    {catalog?.available && <div className="native-resource-grid">{rows.map(item => <article className="native-resource-card" key={item.id}>
      {item.icon ? <img src={resourceIconUrl(catalog.version ?? '', item.icon)} alt="" title={'iconSource' in item && item.iconSource ? `关联物品：${item.iconSource}` : undefined} loading="lazy" decoding="async" /> : (category === 'blocks' || category === 'items') && <span className="catalog-placeholder" title="暂无独立纹理">◇</span>}
      <div className="native-resource-info"><strong>{item.name_zh || item.name_en || item.id}</strong><code>{item.id}</code><small>{item.name_zh && item.name_en}</small></div>
      {['items','biomes','structures','pois'].includes(category) && <button type="button" className="secondary-button" disabled={!canManage || busy || !running || !!locating} onClick={() => action(item)}>{category === 'items' ? '发放' : '定位'}</button>}
    </article>)}{rows.length === 0 && <p className="muted">没有匹配的目录项目。</p>}</div>}
  </section>
}
