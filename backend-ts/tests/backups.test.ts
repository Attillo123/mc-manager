import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { signSession } from '../src/session.js'
import type { NodesStore } from '../src/nodes-store.js'
import type { BackupCapability, BackupPublic } from '../../frontend-react/src/api/client.js'

test('backup routes preserve live roles, exact DTO validation, 202 and disabled ownership', async () => {
  const settings = config({ PILOT_DATABASE_URL: 'postgresql://auth:fixture@localhost/isolated', NODES_DATABASE_URL: 'postgresql://nodes:fixture@localhost/isolated', AUTH_USERS_OWNER: 'typescript', NODES_OWNER: 'typescript', BACKUPS_OWNER: 'typescript' })
  const user = { id: 1, username: 'fixture', role: 'admin', is_active: true, password_hash: 'unused' }
  const calls: unknown[] = []
  const job: BackupPublic = { id: '00000000-0000-4000-8000-000000000001', server_id: 7, status: 'queued', archive: '/mc-manager-backup-00000000-0000-4000-8000-000000000001.zip', directories: ['world'], message: 'queued', created_at: '2026-12-12T00:00:00+00:00', finished_at: null }
  const capability: BackupCapability = { available: true, state: 'available', message: 'available', directories: ['world'], suggested_directory: 'world' }
  const nodes = {
    async backupCapability(id: number) { calls.push(['capability', id]); return capability },
    async listBackups(id: number) { calls.push(['list', id]); return [job] },
    async getBackup(id: number, jobId: string) { calls.push(['get', id, jobId]); return job },
    async createBackup(id: number, requestId: string, directories: string[]) { calls.push(['create', id, requestId, directories]); return job },
  } as unknown as NodesStore
  const users = { async find() { return user }, async users() { return [] }, async create() { return user }, async update() { return user } }
  const app = createApp(settings, { userStore: users, nodes, async list() { return [] } })
  const cookie = `mc_manager_session=${await signSession(user.username, settings.auth!.secret, Math.floor(Date.now() / 1000) + 60)}`
  try {
    assert.equal((await app.inject('/api/v1/servers/7/backup/capability')).statusCode, 401)
    assert.equal((await app.inject({ url: '/api/v1/servers/7/backup/capability', headers: { cookie } })).statusCode, 200)
    assert.equal((await app.inject({ url: '/api/v1/servers/7/backups', headers: { cookie } })).statusCode, 200)
    assert.equal((await app.inject({ url: `/api/v1/servers/7/backup/${job.id}`, headers: { cookie } })).statusCode, 200)
    const payload = { request_id: job.id, directories: ['world'] }
    const created = await app.inject({ method: 'POST', url: '/api/v1/servers/7/backup', headers: { cookie }, payload })
    assert.equal(created.statusCode, 202)
    assert.deepEqual(calls.at(-1), ['create', 7, job.id, ['world']])
    for (const invalid of [
      { ...payload, directories: ['../world'] }, { ...payload, directories: ['world', 'world'] },
      { ...payload, directories: [1] }, { ...payload, request_id: 'not-a-uuid' }, { ...payload, extra: true },
    ]) assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/backup', headers: { cookie }, payload: invalid })).statusCode, 422)
    user.role = 'viewer'
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/servers/7/backup', headers: { cookie }, payload })).statusCode, 403)
    user.is_active = false
    assert.equal((await app.inject({ url: '/api/v1/servers/7/backups', headers: { cookie } })).statusCode, 401)
  } finally { await app.close() }
  assert.throws(() => config({ PILOT_DATABASE_URL: settings.databaseUrl, AUTH_USERS_OWNER: 'typescript', BACKUPS_OWNER: 'typescript' }))
  assert.equal(config({ PILOT_DATABASE_URL: settings.databaseUrl }).backups, undefined)
})
