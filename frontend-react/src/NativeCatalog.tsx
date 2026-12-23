import { useEffect, useMemo, useRef, useState } from 'react'
import { getNativeCatalog, resourceIconUrl, type ResourceEntry, locateNative, type LocationResult } from './api/client'

import { versionCache } from './versionCache'
import { canGive } from './ItemCatalogPicker'
import { PanelIcon } from './PanelNote'
import { CustomItemEditor, initialDraft } from './CustomItemEditor'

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
function CatalogIcon({ version, icons, title, placeholder }: { version: string; icons: string[]; title?: string; placeholder: boolean }) {
  const [index, setIndex] = useState(0)
  if (index >= icons.length) return placeholder ? <span className="catalog-placeholder" title="该版本暂无可用图标">◇</span> : null
  return <img src={resourceIconUrl(version, icons[index])} alt="" title={title} loading="lazy" decoding="async" onError={() => setIndex(current => current + 1)} />
}
const failures = {
  not_found: '在搜索范围内未找到该目标。', invalid: '当前世界不支持该目标。',
  log_gap: '日志发生截断，无法确认本次定位。', timeout: '等待定位回执超时，可能仍在搜索。',
}
const tabs = [
  ['items', '物品'], ['blocks', '方块'], ['biomes', '群系'], ['structures', '结构图鉴'], ['pois', '兴趣点'], ['effects', '效果'],
] as const
type Category = typeof tabs[number][0]

export function NativeCatalog({ id, version, running, busy, canManage, players = [], onRefreshPlayers, onCommand, onError, onNotice }: {
  id: string; version?: string; running: boolean; busy: boolean; canManage: boolean
  players?: string[]; onRefreshPlayers?: () => Promise<void>
  onCommand: (command: string) => Promise<boolean>; onError: (message: string) => void; onNotice: (message: string) => void
}) {
  const { data: catalog, message, canRetry, reload } = useCatalog(id, version)
  const [locating, setLocating] = useState('')
  const [result, setResult] = useState<LocationResult>()
  const [status, setStatus] = useState('')
  const [category, setCategory] = useState<Category>('items')
  const [query, setQuery] = useState('')
  const [player, setPlayer] = useState('')
  const [amount, setAmount] = useState('1')
  const [customId, setCustomId] = useState('')
  const customItem = catalog?.items?.find(entry => entry.id === customId && canGive(entry))
  const editorAnchor = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (customItem) editorAnchor.current?.scrollIntoView?.({ block: 'start' })
  }, [customItem?.id])
  const [effectPlayer, setEffectPlayer] = useState('')
  const [effectLevel, setEffectLevel] = useState('1')
  const [effectDuration, setEffectDuration] = useState('60')
  const [hideParticles, setHideParticles] = useState(false)
  const [refreshingPlayers, setRefreshingPlayers] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const selectedEffectPlayer = running && players.includes(effectPlayer) ? effectPlayer : ''
  useEffect(() => { if (!selectedEffectPlayer) setEffectPlayer('') }, [selectedEffectPlayer])
  useEffect(() => { setCustomId('') }, [id, version, canManage])
  const catalogVersion = catalog?.version ?? version
  const locked = !canManage || busy || submitting || !running
  async function refreshPlayerList() {
    if (!onRefreshPlayers || refreshingPlayers || locked) return
    onError('')
    setRefreshingPlayers(true)
    try {
      await onRefreshPlayers()
    } catch (error) { onError(error instanceof Error ? error.message : '刷新在线玩家失败。') }
    finally { setRefreshingPlayers(false) }
  }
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
      const candidates = [...new Set([block.icon, icons.get(block.id), icons.get(source)].filter((icon): icon is string => !!icon))]
      const iconSource = candidates[0] && source !== block.id && candidates[0] === icons.get(source) ? source : undefined
      return { ...block, iconCandidates: candidates, iconSource }
    })
  }, [catalog])
  const rows = useMemo(() => {
    const values = (category === 'blocks' ? blocks : catalog?.[category]) ?? []
    const needle = query.trim().toLocaleLowerCase()
    return values.filter(item => !needle || [item.id, item.name_zh, item.name_en, ...(item.aliases ?? [])].some(value => value.toLocaleLowerCase().includes(needle)))
  }, [catalog, blocks, category, query])
  async function invoke(command: string): Promise<boolean> {
    setSubmitting(true)
    onError('')
    try {
      const accepted = await onCommand(command)
      if (accepted) onNotice('命令已提交；请在实时控制台确认服务器回执。')
      return accepted
    } catch (error) {
      onError(error instanceof Error ? error.message : '命令发送失败。')
      return false
    } finally { setSubmitting(false) }
  }
  function action(item: ResourceEntry) {
    if (locked || refreshingPlayers) return
    if (category === 'items') {
      if (!/^[A-Za-z0-9_]{3,16}$/.test(player)) { onError('请填写有效的在线玩家名称（3–16 位）。'); return }
      const count = Number(amount)
      if (!Number.isInteger(count) || count < 1 || count > 64) { onError('数量需为 1–64 的整数。'); return }
      void invoke(`give ${player} ${item.id} ${count}`)
    } else if (category === 'biomes') void locate('biome', item.id)
    else if (category === 'structures') void locate('structure', item.id)
    else if (category === 'pois') void locate('poi', item.id)
    else if (category === 'effects') {
      if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(item.id)) { onError('效果 ID 无效。'); return }
      const target = selectedEffectPlayer
      if (!players.includes(target) || !/^[A-Za-z0-9_]{3,16}$/.test(target)) { onError('请先刷新并选择一个在线玩家。'); return }
      const level = Number(effectLevel)
      const maxLevel = Math.max(1, Math.min(255, item.max_level ?? 255))
      if (!Number.isInteger(level) || level < 1 || level > maxLevel) { onError(`效果等级需为 1–${maxLevel} 的整数。`); return }
      const instant = item.id === 'minecraft:instant_damage' || item.id === 'minecraft:instant_health'
      const duration = instant ? 1 : Number(effectDuration)
      if (!instant && (!Number.isInteger(duration) || duration < 1 || duration > 1_000_000)) { onError('持续时间需为 1–1,000,000 秒的整数。'); return }
      void invoke(`effect give ${target} ${item.id} ${duration} ${level - 1} ${hideParticles}`)
    }
  }
  return <section className="detail-section native-catalog">
    <div className="runtime-section-heading"><div><h3>物品与世界图鉴</h3><p className="field-help">实例版本 <code className="meta-badge">{catalog?.version ?? version ?? '未知'}</code></p></div><span className="muted">{catalog?.available ? `${rows.length} 项` : ''}</span></div>
    <div className="native-catalog-tabs" role="tablist">{tabs.map(([key, label]) => <button type="button" role="tab" aria-selected={category === key} className={category === key ? 'active' : ''} key={key} onClick={() => { setCategory(key); setQuery(''); setCustomId('') }}>{label}<span>{catalog?.[key]?.length ?? 0}</span></button>)}</div>
    <div className={category === 'effects' ? 'catalog-filters effect-filters' : 'catalog-filters'}><label>搜索目录<input value={query} onChange={event => setQuery(event.target.value)} placeholder="名称、别名或注册表 ID" /></label>
      {category === 'items' && <><label>目标玩家<input value={player} onChange={event => setPlayer(event.target.value)} placeholder="在线玩家名称" maxLength={16} /></label><label>数量<input type="number" min="1" max="64" value={amount} onChange={event => setAmount(event.target.value)} /></label></>}
      {category === 'effects' && <>
        <label>在线玩家
          <select value={selectedEffectPlayer} onChange={event => setEffectPlayer(event.target.value)} disabled={locked || refreshingPlayers || !players.length}>
            <option value="">{players.length ? '选择玩家' : '暂无在线玩家'}</option>
            {players.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="secondary-button" disabled={!onRefreshPlayers || refreshingPlayers || locked} onClick={() => void refreshPlayerList()}>
          {refreshingPlayers ? '正在刷新…' : '刷新在线玩家'}
        </button>
        <label className="effect-number">效果等级<input type="number" min="1" max="255" value={effectLevel} onChange={event => setEffectLevel(event.target.value)} /></label>
        <label className="effect-number">持续时间（秒）<input type="number" min="1" max="1000000" value={effectDuration} onChange={event => setEffectDuration(event.target.value)} /></label>
        <label className="checkbox-label"><input type="checkbox" checked={hideParticles} onChange={event => setHideParticles(event.target.checked)} />隐藏粒子</label>
        <span className="field-help">等级从 1 开始；瞬间伤害和瞬间治疗仅施加一次。</span>
      </>}
    </div>
    {catalog?.available && catalog.preparation === 'pending' && <p role="status">正在补充当前版本的图标，完成后将自动刷新。</p>}
    {catalog?.available && catalog.preparation === 'failed' && <p role="status">图标补充失败，仍可使用已有图鉴。<button className="secondary-button" onClick={reload}>重试</button></p>}
    {!catalog?.available && <p role="status">{message} {canRetry && <button className="secondary-button" onClick={reload}>重试</button>}</p>}
    {canManage && customItem && category === 'items' && catalog?.available && <div ref={editorAnchor} className="catalog-editor"><CustomItemEditor
      item={customItem} items={catalog.items ?? []} onPick={setCustomId}
      version={catalogVersion} initial={initialDraft(player, amount)} players={players} disabled={locked}
      onRefreshPlayers={onRefreshPlayers ? refreshPlayerList : undefined} onCancel={() => setCustomId('')} onSubmit={invoke} /></div>}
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
    {catalog?.available && <div className="native-resource-grid">{rows.map(item => {
      const iconCandidates = 'iconCandidates' in item && Array.isArray(item.iconCandidates) ? item.iconCandidates as string[] : item.icon ? [item.icon] : []
      const iconSource = 'iconSource' in item && typeof item.iconSource === 'string' ? item.iconSource : undefined
      return <article className="native-resource-card" key={item.id}>
      <CatalogIcon key={iconCandidates.join('|')} version={catalog.version ?? ''} icons={iconCandidates} title={iconSource ? `关联物品：${iconSource}` : undefined} placeholder={category === 'blocks' || category === 'items'} />
      <div className="native-resource-info"><strong>{item.name_zh || item.name_en || item.id}</strong><code>{item.id}</code><small>{item.name_zh && item.name_en}</small></div>
      {category === 'items' ? <div className="native-resource-actions">
        <button type="button" className="secondary-button" disabled={locked || refreshingPlayers || !canGive(item)} onClick={() => action(item)}>发放</button>
        <button type="button" className="secondary-button" aria-expanded={customItem?.id === item.id} disabled={!canManage || submitting || refreshingPlayers || !canGive(item)} onClick={() => setCustomId(current => current === item.id ? '' : item.id)}><PanelIcon name="rules" />{customItem?.id === item.id ? '收起自定义' : '自定义发放'}</button>
      </div> : ['biomes','structures','pois','effects'].includes(category) && <button type="button" className="secondary-button" disabled={locked || !!locating || refreshingPlayers || (category === 'effects' && !selectedEffectPlayer)} onClick={() => action(item)}>{category === 'effects' ? '施加效果' : '定位'}</button>}

    </article>})}{rows.length === 0 && <p className="muted">没有匹配的目录项目。</p>}</div>}
  </section>
}
