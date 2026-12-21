import { PanelNote } from './PanelNote'
import { useEffect, useRef, useState } from 'react'
import { getNativeRules, getNativeGamerule, setNativeGamerule, type RuleDefinition } from './api/client'
import { confirmAction } from './ConfirmDialog'
import { versionCache } from './versionCache'

const useRules = versionCache(getNativeRules)
const display = (value: string) => value === 'true' ? '开启' : value === 'false' ? '关闭' : value

export function NativeGamerules({ id, version, running, busy, canManage }: {
  id: string; version?: string; running: boolean; busy: boolean; canManage: boolean
}) {
  const { data, message, canRetry, reload } = useRules(id, version)
  const [query, search] = useState('')
  const [values, setValues] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [active, setActive] = useState('')
  const [feedback, setFeedback] = useState('')
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const disabled = !running || busy || !!active
  const rows = (data?.rules ?? []).filter(rule => [rule.name, rule.name_zh, rule.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  async function run(rules: RuleDefinition[], value?: string) {
    if (disabled || !rules.length) return
    const ticket = ++generation.current
    if (value !== undefined && (!canManage || !await confirmAction(`确认将 ${rules[0].name_zh || rules[0].name} 修改为 ${display(value)}？`))) return
    setFeedback('')
    for (const rule of rules) {
      if (ticket !== generation.current) return
      const { name } = rule
      setActive(name)
      try {
        const result = value === undefined ? await getNativeGamerule(id, name) : await setNativeGamerule(id, name, value)
        if (ticket !== generation.current) return
        setValues(previous => ({ ...previous, [name]: result.value }))
        if (value !== undefined) {
          setDrafts(previous => ({ ...previous, [name]: '' }))
          setFeedback(`服务器确认：${rule.name_zh || name} · ${display(result.value)}`)
        }
      } catch (error) {
        if (ticket !== generation.current) return
        setValues(previous => ({ ...previous, [name]: '' }))
        setFeedback(`${rule.name_zh || name}：${error instanceof Error ? error.message : '未取得服务器回执。'}`)
        break
      }
    }
    setActive('')
  }
  return <section className="detail-section native-rules">
    <div className="runtime-section-heading"><h3>世界规则 · {version || '未知版本'}</h3><span className="muted">{rows.length} 条</span></div>
    {!data?.available ? <p role="status">{message} {canRetry && <button className="secondary-button" onClick={reload}>重试</button>}</p> : <>
      <PanelNote>{running ? '批量刷新会逐条读取筛选结果，保留未提交的编辑。' : '实例就绪后可读取当前值或修改规则。'}</PanelNote>
      <div className="action-bar"><input type="search" aria-label="搜索世界规则" placeholder="搜索名称、说明或规则 ID" value={query} onChange={e => search(e.target.value)} />
        <button className="secondary-button" disabled={disabled || !rows.length} onClick={() => void run(rows)}>刷新当前值（{rows.length}）</button></div>
      <p role="status">{active ? `等待回执：${active}` : feedback}</p>
      {rows.map(rule => {
        const { name, name_zh, type, minimum, maximum } = rule
        const draft = drafts[name] ?? ''
        const edit = (next: string) => setDrafts(previous => ({ ...previous, [name]: next }))
        return <article className="rule-row" key={name}>
          <div><strong>{name_zh || name}</strong> <code>{name}</code>
            <p className="field-help">{rule.description}</p>
            <small>默认：{display(String(rule.default))}{type !== 'bool' && ` · ${type === 'int' ? '整数' : '数值'} ${minimum} 至 ${maximum}`}</small></div>
          <div className="action-bar"><span>当前：{values[name] ? display(values[name]) : '未读取'}</span>
            <button type="button" className="secondary-button" disabled={disabled} onClick={() => void run([rule])}>读取</button>
            {canManage && <form onSubmit={e => { e.preventDefault(); if (draft) void run([rule], draft) }}>
              {type === 'bool' ? <select aria-label={`${name} 新值`} required disabled={disabled} value={draft} onChange={e => edit(e.target.value)}>
                <option value="">选择新值</option><option value="true">开启</option><option value="false">关闭</option></select>
                : <input aria-label={`${name} 新值`} type="number" required disabled={disabled} value={draft} min={minimum ?? undefined} max={maximum ?? undefined} step={type === 'int' ? 1 : 'any'} placeholder="新值" onChange={e => edit(e.target.value)} />}
              <button className="primary-button" disabled={disabled || !draft || draft === values[name]}>应用</button>
            </form>}
          </div>
        </article>
      })}
      {!rows.length && <p className="muted">没有匹配的规则。</p>}
    </>}
  </section>
}
