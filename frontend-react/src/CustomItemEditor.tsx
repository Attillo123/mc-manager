import { useEffect, useId, useMemo, useState } from 'react'
import { buildCustomGiveCommand, commandByteLength, NAME_COLORS, RAINBOW_COLORS, supportsDataComponents, ENCHANTMENTS, type CustomItemDraft } from './customItem'
import { enchantmentHints, enchantmentsConflict, hintLabels } from './enchantmentCompatibility'
import { PanelIcon, PanelNote } from './PanelNote'
import { resourceIconUrl } from './api/client'
import { ItemCatalogPicker, ItemIcon, itemName, type CatalogItem } from './ItemCatalogPicker'
import './CustomItemEditor.css'

export const initialDraft = (player: string, amount: string): CustomItemDraft => ({
  player, amount, name: '', color: '#ff5555', rainbow: false, bold: false, italic: false,
  underline: false, strikethrough: false, lore: '', enchantments: [], unbreakable: false, hideTooltip: false,
})

const styles = [
  ['bold', 'B', '粗体'], ['italic', 'I', '斜体'], ['underline', 'U', '下划线'], ['strikethrough', 'S', '删除线'],
] as const

export function CustomItemEditor({ item, items, onPick, iconUrl = resourceIconUrl, version, initial, players, disabled, onRefreshPlayers, onCancel, onSubmit, copyNote }: {
  item: CatalogItem; items: readonly CatalogItem[]; onPick: (id: string) => void
  iconUrl?: (version: string, icon: string) => string; version?: string; initial: CustomItemDraft
  players: string[]; disabled: boolean
  onRefreshPlayers?: () => Promise<void>
  copyNote?: string
  onCancel?: () => void; onSubmit?: (command: string) => Promise<boolean>
}) {
  const [draft, setDraft] = useState(initial)
  const iconFor = (entry: CatalogItem) => entry.icon && version ? iconUrl(version, entry.icon) : undefined
  const icon = iconFor(item)
  const name = itemName(item)
  const uid = useId().replaceAll(':', '')
  const [sending, setSending] = useState(false)
  const [refreshingPlayers, setRefreshingPlayers] = useState(false)
  const [localError, setLocalError] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => { setCopied(false); setLocalError('') }, [item.id])
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])
  const generated = useMemo(() => {
    try { return { command: buildCustomGiveCommand(item.id, draft), error: '' } }
    catch (error) { return { command: '', error: error instanceof Error ? error.message : '物品参数无效。' } }
  }, [item.id, draft])
  const command = generated.command
  const bytes = command ? commandByteLength(command) : 0
  const supported = supportsDataComponents(version)
  const withinLimit = bytes <= 512
  const valid = !!command && withinLimit && supported
  const previewError = !supported ? '自定义发放需要 Java 版 1.21.5 或更新版本。' : generated.error || (!withinLimit ? `超出 ${bytes - 512} 字节，请缩短名称、描述或减少附魔。` : '')
  const decoration = [draft.underline ? 'underline' : '', draft.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ')

  function update<K extends keyof CustomItemDraft>(key: K, value: CustomItemDraft[K]) {
    setDraft(current => ({ ...current, [key]: value }))
    setLocalError('')
    setCopied(false)
  }
  async function refreshPlayers() {
    if (!onRefreshPlayers || refreshingPlayers || disabled) return
    setRefreshingPlayers(true)
    try { await onRefreshPlayers() }
    catch (error) { setLocalError(error instanceof Error ? error.message : '刷新在线玩家失败。') }
    finally { setRefreshingPlayers(false) }
  }
  async function copyCommand() {
    if (!command || !supported) return
    try { await navigator.clipboard.writeText(command); setCopied(true); setLocalError('') }
    catch { setLocalError('无法访问剪贴板，请手动复制命令预览。') }
  }
  async function submit() {
    setLocalError('')
    if (!onSubmit || !valid || disabled || sending || refreshingPlayers) return
    setSending(true)
    try {
      const ok = await onSubmit(command)
      if (ok) onCancel?.()
    } catch (error) { setLocalError(error instanceof Error ? error.message : '命令发送失败。') }
    finally { setSending(false) }
  }

  function setEnchantment(index: number, patch: Partial<CustomItemDraft['enchantments'][number]>) {
    update('enchantments', draft.enchantments.map((entry, i) => i === index ? { ...entry, ...patch } : entry))
  }
  function chooseColor(color: string) {
    update('color', color)
    update('rainbow', false)
  }
  const count = Number(draft.amount)
  const colorName = NAME_COLORS.find(([, color]) => color === draft.color)?.[0]
  const enchants = draft.enchantments.filter(entry => entry.id)
  const { hints, groups } = useMemo(() => enchantmentHints(item.id, draft.unbreakable, version), [item.id, draft.unbreakable, version])
  const selectedIds = new Set(enchants.map(entry => entry.id))
  const selected = ENCHANTMENTS.filter(e => selectedIds.has(e.id))
  const hasConflict = selected.some(e => selected.some(other => enchantmentsConflict(e.id, other.id)))
  const showStyle = !!draft.name
  const namePreview = <div className="ci-title" data-dark={showStyle && !draft.rainbow && ['#000000', '#555555', '#0000aa', '#aa0000', '#aa00aa'].includes(draft.color)} style={{color: showStyle ? draft.color : undefined, fontWeight: showStyle && draft.bold ? 700 : 500, fontStyle: showStyle && draft.italic ? 'italic' : undefined, textDecoration: showStyle ? decoration : undefined}}>
    {showStyle && draft.rainbow ? [...draft.name].map((char, i) => <span key={i} style={{color: RAINBOW_COLORS[i % RAINBOW_COLORS.length]}}>{char}</span>) : draft.name || name}
  </div>

  return <section className="custom-item-editor" aria-label={`自定义发放：${name}`}>
    <header className="ci-header">
      <span className="ci-mark"><PanelIcon name="tools" /></span>
      <div><h4>自定义物品生成器</h4><div className="ci-meta">{name} <code className="meta-badge">Java {version || '版本未知'}</code></div></div>
      <ItemCatalogPicker items={items} selected={item.id} iconFor={iconFor} onPick={onPick} disabled={sending} />
      {onCancel && <button type="button" className="secondary-button" onClick={onCancel}><PanelIcon name="close" />收起</button>}
    </header>
    <div className="ci-layout">
      <div className="ci-fields">
        <div className="ci-section">
          <h5><PanelIcon name="players" />发放设置</h5>
          <div className="ci-target">
            <div className="ci-stack">
              <label htmlFor={`${uid}-player`}>目标玩家</label>
              <div className="ci-inline">
                <input id={`${uid}-player`} list={`${uid}-players`} value={draft.player} maxLength={16} onChange={e => update('player', e.target.value)} placeholder={onSubmit ? '输入或选择在线玩家' : '输入玩家名称'} />
                <datalist id={`${uid}-players`}>{players.map(name => <option key={name} value={name} />)}</datalist>
                {onRefreshPlayers && <button type="button" className="secondary-button ci-square" disabled={disabled || refreshingPlayers} onClick={refreshPlayers} aria-label="刷新在线玩家" title="刷新在线玩家" aria-busy={refreshingPlayers}><PanelIcon name="refresh" /></button>}
              </div>
            </div>
            <div className="ci-stack">
              <div className="ci-between"><label htmlFor={`${uid}-amount`}>数量</label><small>1–64</small></div>
              <div className="ci-stepper">
                <button type="button" aria-label="减少数量" disabled={count <= 1} onClick={() => update('amount', String(Math.min(64, count - 1)))}>−</button>
                <input id={`${uid}-amount`} type="number" min="1" max="64" value={draft.amount} onChange={e => update('amount', e.target.value)} />
                <button type="button" aria-label="增加数量" disabled={count >= 64} onClick={() => update('amount', String(Math.max(1, count + 1)))}>+</button>
              </div>
            </div>
          </div>
        </div>
        <div className="ci-section">
          <h5><PanelIcon name="book" />名称与描述</h5>
          <div className="ci-stack">
            <label htmlFor={`${uid}-name`}>自定义名称</label>
            <div className="ci-name-row">
              <input id={`${uid}-name`} value={draft.name} maxLength={128} onChange={e => update('name', e.target.value)} placeholder="留空保留原名" />
              <div role="group" aria-label="字体样式" className="ci-format">
                {styles.map(([key, symbol, label]) => <button key={key} type="button" className={`ci-${key}`} aria-label={label} title={label} aria-pressed={draft[key]} onClick={() => update(key, !draft[key])}>{symbol}</button>)}
              </div>
            </div>
          </div>
          <div className="ci-stack" role="group" aria-label="名称颜色">
            <div className="ci-between"><span>名称颜色</span><small>{draft.rainbow ? '逐字着色' : `${colorName} · ${draft.color.toUpperCase()}`}</small></div>
            <div className="ci-colors">
              <div className="ci-palette">{NAME_COLORS.map(([label, color]) => {
                const selected = !draft.rainbow && draft.color === color
                return <button type="button" aria-label={label} title={label} aria-pressed={selected} key={color} onClick={() => chooseColor(color)}>
                  <span style={{backgroundColor: color}}>{selected && <PanelIcon name="check" />}</span>
                </button>
              })}</div>
              <button type="button" className="ci-rainbow" aria-label="彩虹渐变" aria-pressed={draft.rainbow} onClick={() => update('rainbow', !draft.rainbow)}><i />彩虹渐变</button>
            </div>
            {showStyle && <div className="ci-inline-preview" aria-hidden="true"><small>预览</small>{namePreview}</div>}
          </div>
          <div className="ci-stack">
            <div className="ci-between"><label htmlFor={`${uid}-lore`}>物品描述 <small>Lore</small></label><small>每行一条 · 最多 16 行</small></div>
            <textarea id={`${uid}-lore`} rows={2} value={draft.lore} onChange={e => update('lore', e.target.value)} placeholder="添加一段物品故事（可选）" />
          </div>
        </div>
        <div className="ci-section">
          <div className="ci-between">
            <h5><PanelIcon name="rules" />附魔与属性</h5>
            <button type="button" className="secondary-button ci-add" disabled={draft.enchantments.length >= ENCHANTMENTS.length} onClick={() => update('enchantments', [...draft.enchantments, { id: '', level: '1' }])}><PanelIcon name="plus" />添加附魔</button>
          </div>
          {!!draft.enchantments.length && <div className="ci-stack">
            <PanelNote>{hasConflict
              ? '互斥附魔仍可用指令同时写入，但效果不一定叠加。'
              : '按原版常见行为提示，所有附魔均可添加。'}</PanelNote>
            <div className="ci-enchant"><span>附魔类型</span><span>等级 <small>1–255</small></span></div>
            {draft.enchantments.map((entry, index) => {
              const hint = hints.get(entry.id)
              // Replacing this row removes its old enchantment from the comparison.
              const others = selected.filter(e => e.id !== entry.id)
              const conflicts = others.filter(e => enchantmentsConflict(e.id, entry.id))
              const hintId = `${uid}-hint-${index}`
              return <div className="ci-enchant" key={index}>
                <select aria-label={`附魔 ${index + 1}`} aria-describedby={hint ? hintId : undefined} value={entry.id} onChange={e => setEnchantment(index, {id: e.target.value})}>
                  <option value="">选择附魔</option>
                  {groups.map(({ status, options }) => {
                    const available = options.filter(e => e.id === entry.id || !selectedIds.has(e.id))
                    return available.length > 0 && <optgroup key={status} label={hintLabels[status]}>
                      {available.map(e => {
                        const conflict = e.id !== entry.id && others.some(other => enchantmentsConflict(e.id, other.id))
                        return <option key={e.id} value={e.id}>{e.name}{conflict ? ' · 互斥' : ''}</option>
                      })}
                    </optgroup>
                  })}
                </select>
                <input aria-label={`附魔等级 ${index + 1}`} type="number" min="1" max="255" value={entry.level} onChange={e => setEnchantment(index, {level: e.target.value})} />
                <button type="button" className="secondary-button ci-square ci-remove" title="移除附魔" aria-label={`移除附魔 ${index + 1}`} onClick={() => update('enchantments', draft.enchantments.filter((_, i) => i !== index))}><PanelIcon name="close" /></button>
                {hint && <div className="ci-hints" id={hintId} aria-live="polite">
                  <div className="ci-hint" data-status={hint.status}><span>{hintLabels[hint.status]}</span>{hint.detail}</div>
                  {conflicts.length > 0 && <div className="ci-hint ci-conflict">
                    <span>原版互斥</span>与{conflicts.map(e => '「' + e.name + '」').join('、')}互斥
                  </div>}
                </div>}
              </div>
            })}
          </div>}
          <div className="ci-properties">
            {([['unbreakable', '不可破坏'], ['hideTooltip', '隐藏物品提示']] as const).map(([key, label]) => <label key={key}>
              <input type="checkbox" role="switch" checked={draft[key]} onChange={e => update(key, e.target.checked)} />{label}
            </label>)}
          </div>
        </div>
      </div>
      <div className="ci-output">
        <div className="ci-preview">
          <div className="ci-stage">
            <h5><PanelIcon name="cube" />物品预览</h5>
            <span className="ci-count">× {draft.amount || '–'}</span>
            <div className="ci-sprite"><ItemIcon key={icon} src={icon} alt={name} /></div>
          </div>
          <div className="ci-tooltip">
            <div aria-label="名称预览">{namePreview}</div>
            {enchants.map(entry => <div className="ci-magic" key={entry.id}>{ENCHANTMENTS.find(e => e.id === entry.id)?.name} <b>{entry.level}</b></div>)}
            {draft.lore && <div className="ci-lore">{draft.lore}</div>}
            {draft.unbreakable && <div className="ci-magic">不可破坏</div>}
            <code className="meta-badge">{item.id}</code>
          </div>
        </div>
        {draft.hideTooltip && <PanelNote>游戏中将隐藏物品提示，此处仍展示编辑内容。</PanelNote>}
        <div className="ci-command">
          <div className="ci-between"><h5><PanelIcon name="terminal" />命令预览</h5>
            <button type="button" className="secondary-button" disabled={!command || !supported} onClick={copyCommand} aria-live="polite"><PanelIcon name={copied ? 'check' : 'copy'} />{copied ? '已复制' : '复制命令'}</button>
          </div>
          <textarea readOnly aria-label="命令预览" spellCheck={false} rows={6} value={command} placeholder="填写有效参数后生成命令" />
          <div className="ci-usage" data-over={!withinLimit}>
            <progress max={512} value={bytes} aria-label="命令字节用量" /><span>{bytes} / 512 字节</span>
          </div>
        </div>
        {(previewError || localError) && <div role="status"><PanelNote warning>{localError || previewError}</PanelNote></div>}
        {onSubmit ? <button type="button" className="primary-button ci-send" disabled={disabled || sending || refreshingPlayers || !valid} onClick={submit}><PanelIcon name="enter" />{sending ? '正在发送…' : '确认并发放'}</button> :
          <PanelNote>{copyNote ?? '远程图鉴仅生成命令。复制后在目标服务器控制台执行。'}</PanelNote>}
      </div>
    </div>
  </section>
}
