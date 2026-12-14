import assert from 'node:assert/strict'
import { test } from 'node:test'
import pg from 'pg'
import { provisionRoles } from '../src/provision-roles.js'

function client(queryLog: string[]): Pick<pg.Client, 'query'> {
  return {
    async query(sql: string) {
      queryLog.push(sql)
      if (sql.includes('current_database()')) return { rows: [{ current_database: 'mc_manager', superuser: true }] } as never
      if (sql.includes('SELECT EXISTS')) return { rows: [{ exists: false }] } as never
      return { rows: [] } as never
    },
  } as unknown as Pick<pg.Client, 'query'>
}

test('provisions only the restricted TypeScript users and nodes permissions', async () => {
  const statements: string[] = []
  await provisionRoles(client(statements), 'mc_manager', 'a'.repeat(64), 'b'.repeat(64))

  assert.ok(statements.some(sql => sql.includes('CREATE ROLE mc_manager_auth') && sql.includes('NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS')))
  assert.ok(statements.some(sql => sql.includes('CREATE ROLE mc_manager_nodes') && sql.includes('NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS')))
  assert.ok(statements.includes('GRANT SELECT,INSERT,UPDATE ON public.users TO mc_manager_auth'))
  assert.ok(statements.some(sql => sql.includes('GRANT SELECT(id,node_id,remote_daemon_id,remote_instance_id,name,instance_type,reported_version,last_status) ON public.server_instances TO mc_manager_auth')))
  assert.ok(statements.includes('GRANT SELECT,INSERT,UPDATE,DELETE ON public.mcsm_nodes TO mc_manager_nodes'))
  assert.ok(statements.includes('GRANT UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs TO mc_manager_nodes'))
  assert.ok(!statements.some(sql => /GRANT .* ON public\.users TO mc_manager_nodes/.test(sql)))
  assert.ok(!statements.some(sql => /GRANT (?:SELECT|INSERT|UPDATE|DELETE) ON public\.server_instances TO mc_manager_auth$/.test(sql)))
})

test('requires a dedicated PostgreSQL administrator and URL-safe role secrets', async () => {
  const statements: string[] = []
  await assert.rejects(provisionRoles(client(statements), 'mc_manager', 'short', 'b'.repeat(64)))
  assert.equal(statements.some(sql => sql.startsWith('CREATE ROLE')), false)
  await assert.rejects(provisionRoles(client(statements), 'other_database', 'a'.repeat(64), 'b'.repeat(64)))
})
