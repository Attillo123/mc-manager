import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { HttpFailure } from './users.js'
export type Rule = { name: string; name_zh: string; description: string; type: 'bool' | 'int' | 'float'; default: boolean | number; minimum: number | null; maximum: number | null }
export type RuleCatalog = { version: string | null; available: boolean; rules: Rule[]; message: string | null }
const rulePattern = /^(?:[a-z0-9_.-]+:)?[A-Za-z][A-Za-z0-9_]*(?![\s\S])/
const versionPattern = /^(?:1\.(?:2[0-9]|[3-9][0-9])(?:\.\d+)?|(?:2[6-9]|[3-9][0-9])\.\d+(?:\.\d+)?)(?![\s\S])/
const root = fileURLToPath(new URL('../../backend/app/data/minecraft/', import.meta.url))
export function ruleName(name: string): string {
  if (name.length > 128 || !rulePattern.test(name)) throw new Error('世界规则名称格式无效')
  return name
}
export function ruleValue(rule: Rule, value: unknown, floatToken = false): boolean | number {
  if (rule.type === 'bool') {
    if (typeof value !== 'boolean') throw new Error('该规则只接受布尔值')
  } else {
    if (typeof value !== 'number' || rule.type === 'int' && (!Number.isInteger(value) || floatToken)) throw new Error(rule.type === 'int' ? '该规则需要整数' : '该规则需要数值')
    if (!Number.isFinite(value) || value < rule.minimum! || value > rule.maximum!) throw new Error('规则值须在 ' + rule.minimum + ' 到 ' + rule.maximum + ' 之间')
  }
  return value as boolean | number
}
export async function loadRules(version: string | null, dataRoot = root): Promise<RuleCatalog> {
  const empty = (message: string): RuleCatalog => ({ version, available: false, rules: [], message })
  if (!version || !versionPattern.test(version)) return empty('服务器未报告可识别的精确版本，世界规则不可用。')
  try {
    const data = JSON.parse(await readFile(join(dataRoot, version, 'gamerules.json'), 'utf8'))
    if (data.version !== version || typeof data.source !== 'string' || !data.source.trim() || !Array.isArray(data.rules) || !data.rules.length || data.rules.length > 512) throw new Error('Invalid catalog')
    const rules: Rule[] = data.rules.map((row: Record<string, unknown>) => {
      if (!row || typeof row !== 'object' || Object.keys(row).some(key => !['name','name_zh','description','type','default','minimum','maximum'].includes(key)) || typeof row.name !== 'string' || !['bool','int','float'].includes(String(row.type))) throw new Error('Invalid rule')
      ruleName(row.name)
      const rule = { name_zh: '', description: '', minimum: null, maximum: null, ...row } as Rule
      if (typeof rule.name_zh !== 'string' || typeof rule.description !== 'string') throw new Error('Invalid text')
      if (rule.type === 'bool') { if (typeof rule.default !== 'boolean' || rule.minimum !== null || rule.maximum !== null) throw new Error('Invalid bool') }
      else {
        if (typeof rule.minimum !== 'number' || typeof rule.maximum !== 'number' || !Number.isFinite(rule.minimum) || !Number.isFinite(rule.maximum) || rule.minimum > rule.maximum || rule.type === 'int' && (!Number.isInteger(rule.minimum) || !Number.isInteger(rule.maximum))) throw new Error('Invalid range')
        ruleValue(rule, rule.default)
      }
      return rule
    })
    if (new Set(rules.map(rule => rule.name)).size !== rules.length) throw new Error('Duplicate rule')
    return { version, available: true, rules, message: null }
  } catch { return empty('缺少或无法读取 ' + version + ' 的 gamerules.json，请导入该精确版本的规则定义。') }
}
export function requireRule(catalog: RuleCatalog, name: string): Rule {
  ruleName(name)
  if (!catalog.available) throw new HttpFailure(422, { code: 'VERSION_DATA_UNAVAILABLE', message: catalog.message || '规则数据不可用' })
  const rule = catalog.rules.find(rule => rule.name === name)
  if (!rule) throw new HttpFailure(422, { code: 'RULE_NOT_SUPPORTED', message: '目标版本不支持该世界规则' })
  return rule
}
export function decimal(value: number): string {
  const text = String(value)
  if (!/[eE]/.test(text)) return text
  const [mantissa, exponent] = text.toLowerCase().split('e'), negative = mantissa.startsWith('-')
  const unsigned = mantissa.replace('-', ''), digits = unsigned.replace('.', ''), point = unsigned.split('.')[0].length + Number(exponent)
  return (negative ? '-' : '') + (point <= 0 ? '0.' + '0'.repeat(-point) + digits : point >= digits.length ? digits + '0'.repeat(point - digits.length) : digits.slice(0, point) + '.' + digits.slice(point))
}
export function buildRule(rule: Rule, value: unknown, floatToken = false): string {
  ruleName(rule.name)
  const valid = ruleValue(rule, value, floatToken)
  const text = typeof valid === 'boolean' ? String(valid) : Object.is(valid,-0) && floatToken ? '-0.0' : decimal(valid) + (floatToken && Number.isInteger(valid) && Math.abs(valid) < 1e16 ? '.0' : '')
  return 'gamerule ' + rule.name + ' ' + text
}
export function parseRule(line: string, rule: Rule): boolean | number | null {
  const names = [rule.name, ...(rule.name.startsWith('minecraft:') ? [rule.name.slice(10)] : [])].map(name => name.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'))
  const match = new RegExp('^(?:Game rule |Gamerule )?(?:' + names.join('|') + ') is currently set to:? (true|false|-?\\d+(?:\\.\\d+)?)(?![\\s\\S])').exec(line)
  if (!match) return null
  const raw = match[1]
  if (rule.type === 'int' && !/^-?\d+$/.test(raw)) return null
  const value = rule.type === 'bool' && ['true','false'].includes(raw) ? raw === 'true' : Number(raw)
  try { return ruleValue(rule, value) } catch { return null }
}
