import api, { type ToolResult } from './api'

export interface RuleDefinition {
  name: string
  name_zh: string
  description: string
  type: 'bool' | 'int' | 'float'
  default: boolean | number
  minimum: number | null
  maximum: number | null
}
export interface RuleCatalog {
  version: string | null
  available: boolean
  rules: RuleDefinition[]
  message: string | null
}
export interface RuleCurrent {
  name: string
  value: boolean | number | null
  refreshed: boolean
  message: string | null
}
export interface WhitelistSnapshot {
  server_id: number
  enabled: boolean | null
  status_source: string | null
  players: string[]
  members_refreshed: boolean
  members_source: string | null
  message: string | null
}
export interface BackupCapability {
  available: boolean
  state: 'available' | 'unsupported' | 'unavailable' | 'busy' | 'stop_required'
  message: string
  directories: string[]
  suggested_directory: string | null
}
export interface BackupJob {
  id: string
  server_id: number
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown'
  archive: string
  directories: string[]
  message: string
  created_at: string
  finished_at: string | null
}

export async function getRules(id: number): Promise<RuleCatalog> {
  return (await api.get<RuleCatalog>(`/servers/${id}/gamerules`, { timeout: 25_000 })).data
}
export async function getRule(id: number, rule: string): Promise<RuleCurrent> {
  return (await api.get<RuleCurrent>(`/servers/${id}/gamerules/${encodeURIComponent(rule)}`, { timeout: 40_000 })).data
}
export async function setRule(id: number, rule: string, value: boolean | number): Promise<ToolResult> {
  return (await api.put<ToolResult>(`/servers/${id}/gamerules/${encodeURIComponent(rule)}`, { value }, { timeout: 25_000 })).data
}
export async function getWhitelist(id: number): Promise<WhitelistSnapshot> {
  return (await api.get<WhitelistSnapshot>(`/servers/${id}/whitelist`, { timeout: 60_000 })).data
}
export async function changeWhitelist(id: number, action: 'on' | 'off' | 'reload' | 'add' | 'remove', player = ''): Promise<ToolResult> {
  const base = `/servers/${id}/whitelist`
  if (action === 'remove') return (await api.delete<ToolResult>(`${base}/players/${encodeURIComponent(player)}`, { timeout: 25_000 })).data
  return (await api.post<ToolResult>(action === 'add' ? `${base}/players` : `${base}/${action}`, action === 'add' ? { player } : undefined, { timeout: 25_000 })).data
}
export async function getBackupCapability(id: number): Promise<BackupCapability> {
  return (await api.get<BackupCapability>(`/servers/${id}/backup/capability`, { timeout: 60_000 })).data
}
export async function getBackups(id: number): Promise<BackupJob[]> {
  return (await api.get<BackupJob[]>(`/servers/${id}/backups`)).data
}
export async function getBackup(id: number, jobId: string): Promise<BackupJob> {
  return (await api.get<BackupJob>(`/servers/${id}/backup/${encodeURIComponent(jobId)}`, { timeout: 25_000 })).data
}
export async function createBackup(id: number, requestId: string, directories: string[]): Promise<BackupJob> {
  return (await api.post<BackupJob>(`/servers/${id}/backup`, { request_id: requestId, directories }, { timeout: 60_000 })).data
}
