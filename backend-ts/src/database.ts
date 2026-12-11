import pg from 'pg'
// Use the generated existing contract; no second handwritten business DTO.
import type { components } from '../../frontend-react/src/api/schema.js'
export type Server = components['schemas']['ServerPublic']

export function database(connectionString: string) {
  const pool = new pg.Pool({
    connectionString, max: 4, connectionTimeoutMillis: 3000,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000',
    application_name: 'mc-manager-readonly-pilot',
  })
  // Prevent an unhandled idle-client error from printing connection details.
  pool.on('error', () => {})
  return {
    async checkRole() {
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
    close: () => pool.end(),
  }
}
