import pg from 'pg'
import type { StoredUser, User, UserStore } from './users.js'
// Use the generated existing contract; no second handwritten business DTO.
import type { components } from '../../frontend-react/src/api/schema.js'
export type Server = components['schemas']['ServerPublic']

export function database(connectionString: string, authUsers = false) {
  const pool = new pg.Pool({
    connectionString, max: 4, connectionTimeoutMillis: 3000,
    options: `${authUsers ? '' : '-c default_transaction_read_only=on '}-c statement_timeout=5000`,
    application_name: 'mc-manager-readonly-pilot',
  })
  // Prevent an unhandled idle-client error from printing connection details.
  pool.on('error', () => {})
  let writer: pg.PoolClient | undefined
  const columns = 'id, username, role, is_active'
  const userStore: UserStore = {
    async find(username) { return (await pool.query<StoredUser>(`SELECT ${columns}, password_hash FROM public.users WHERE username=$1`, [username])).rows[0] },
    async users() { return (await pool.query<User>(`SELECT ${columns} FROM public.users ORDER BY id`)).rows },
    async create(username, passwordHash, role) {
      if (!writer) throw new Error('Auth/users writer ownership required')
      return (await writer.query<User>(`INSERT INTO public.users (username,password_hash,role,is_active) VALUES ($1,$2,$3,true) RETURNING ${columns}`, [username, passwordHash, role])).rows[0]
    },
    async update(id, values) {
      const entries = Object.entries(values)
      if (!entries.length) return (await pool.query<User>(`SELECT ${columns} FROM public.users WHERE id=$1`, [id])).rows[0]
      // Keys are internal allowlisted names, never request-provided identifiers.
      if (entries.some(([key]) => !['role', 'is_active', 'password_hash'].includes(key))) throw new Error('Invalid user update')
      if (!writer) throw new Error('Auth/users writer ownership required')
      return (await writer.query<User>(`UPDATE public.users SET ${entries.map(([key], index) => `${key}=$${index + 2}`).join(',')}, updated_at=now() WHERE id=$1 RETURNING ${columns}`, [id, ...entries.map(([, value]) => value)])).rows[0]
    },
  }
  return {
    async health(): Promise<void> { await pool.query('SELECT 1') },
    async acquireWriter() {
      writer = await pool.connect()
      const result = await writer.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(736301, 3) AS locked')
      if (!result.rows[0].locked) { writer.release(); writer = undefined; throw new Error('Auth/users writer already running') }
      // Losing the lock connection must stop serving writes.
      writer.on('error', () => { process.exitCode = 1; process.kill(process.pid, 'SIGTERM') })
    },
    ...(authUsers ? { userStore } : {}),
    async checkRole() {
      if (authUsers) {
        const result = await pool.query<{ unsafe: boolean }>(`SELECT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls
          OR has_schema_privilege(current_user, 'public', 'CREATE')
          OR NOT has_table_privilege(current_user, 'public.users', 'SELECT')
          OR NOT has_table_privilege(current_user, 'public.users', 'INSERT')
          OR NOT has_table_privilege(current_user, 'public.users', 'UPDATE')
          OR NOT has_sequence_privilege(current_user, 'public.users_id_seq', 'USAGE')
          OR has_table_privilege(current_user, 'public.users', 'DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_table_privilege(current_user, 'public.server_instances', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_table_privilege(current_user, 'public.mcsm_nodes', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_table_privilege(current_user, 'public.backup_jobs', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS unsafe
          FROM pg_roles WHERE rolname=current_user`)
        if (result.rows.length !== 1 || result.rows[0].unsafe) throw new Error('A dedicated users-only writer role is required')
        return
      }
      const result = await pool.query<{ unsafe: boolean }>(`
        SELECT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls
          OR has_table_privilege(current_user, 'public.server_instances', 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_schema_privilege(current_user, 'public', 'CREATE')) AS unsafe
        FROM pg_roles WHERE rolname = current_user`)
      if (result.rows.length !== 1 || result.rows[0].unsafe) throw new Error('A dedicated SELECT-only role is required')
    },
    async list(): Promise<Server[]> {
      const result = await pool.query<Server>(`
        SELECT id, node_id, remote_daemon_id, remote_instance_id, name,
               instance_type, reported_version, last_status
        FROM public.server_instances ORDER BY name`)
      return result.rows
    },
    async close() {
      if (writer) { await writer.query('SELECT pg_advisory_unlock(736301, 3)'); writer.release(); writer = undefined }
      await pool.end()
    },
  }
}
