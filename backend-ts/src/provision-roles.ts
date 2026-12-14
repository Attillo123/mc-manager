import pg from 'pg'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type QueryClient = Pick<pg.Client, 'query'>

const authRole = 'mc_manager_auth'
const nodesRole = 'mc_manager_nodes'
const rolePasswordPattern = /^[0-9a-f]{64}$/
const backupColumns = 'id,server_id,active_server_id,status,archive,directories,message,created_at,finished_at,deadline_at'

function rolePassword(value: string) {
  if (!rolePasswordPattern.test(value)) throw new Error('Role passwords must be 64 lowercase hexadecimal characters')
  return `'${value}'`
}

async function ensureRole(client: QueryClient, name: string, passwordLiteral: string) {
  const exists = await client.query<{ exists: boolean }>('SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=$1) AS exists', [name])
  if (exists.rows[0].exists) {
    const unsafe = await client.query<{ unsafe: boolean }>(`SELECT
      EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname=$1) OR member=(SELECT oid FROM pg_roles WHERE rolname=$1))
      OR EXISTS (SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=$1))
      OR EXISTS (SELECT 1 FROM pg_class WHERE relowner=(SELECT oid FROM pg_roles WHERE rolname=$1))
      OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner=(SELECT oid FROM pg_roles WHERE rolname=$1)) AS unsafe`, [name])
    if (unsafe.rows[0].unsafe) throw new Error('Managed database role has memberships or owns database objects')
    await client.query(`ALTER ROLE ${name} WITH LOGIN PASSWORD ${passwordLiteral} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`)
  } else {
    await client.query(`CREATE ROLE ${name} WITH LOGIN PASSWORD ${passwordLiteral} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`)
  }
}

export async function provisionRoles(
  client: QueryClient,
  databaseName: string,
  authPassword: string,
  nodesPassword: string,
  setPhase: (phase: string) => void = () => {},
) {
  setPhase('validate database and role credentials')
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(databaseName)) throw new Error('Invalid database name')
  const authPasswordLiteral = rolePassword(authPassword)
  const nodesPasswordLiteral = rolePassword(nodesPassword)
  setPhase('verify database administrator connection')
  const identity = await client.query<{ current_database: string; superuser: boolean }>(`SELECT current_database(), r.rolsuper AS superuser
    FROM pg_roles r WHERE r.rolname=current_user`)
  if (identity.rows.length !== 1 || identity.rows[0].current_database !== databaseName || !identity.rows[0].superuser) {
    throw new Error('A database administrator connection to the application database is required')
  }

  setPhase('create or update the auth role')
  await ensureRole(client, authRole, authPasswordLiteral)
  setPhase('create or update the nodes role')
  await ensureRole(client, nodesRole, nodesPasswordLiteral)

  // The application database is dedicated to mc-manager. Revoke legacy
  // PostgreSQL defaults before granting the two restricted runtime roles.
  setPhase('restrict public schema and runtime role defaults')
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
  for (const role of [authRole, nodesRole]) {
    await client.query(`REVOKE ALL PRIVILEGES ON DATABASE ${databaseName} FROM ${role}`)
    await client.query(`GRANT CONNECT ON DATABASE ${databaseName} TO ${role}`)
    await client.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${role}`)
    await client.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${role}`)
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`)
  }

  setPhase('grant auth role access')
  await client.query(`GRANT SELECT,INSERT,UPDATE ON public.users TO ${authRole}`)
  await client.query(`GRANT USAGE ON SEQUENCE public.users_id_seq TO ${authRole}`)
  await client.query(`GRANT SELECT(id,node_id,remote_daemon_id,remote_instance_id,name,instance_type,reported_version,last_status) ON public.server_instances TO ${authRole}`)

  setPhase('grant nodes and backup role access')
  await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON public.mcsm_nodes TO ${nodesRole}`)
  await client.query(`GRANT SELECT,INSERT,UPDATE ON public.server_instances TO ${nodesRole}`)
  await client.query(`GRANT USAGE ON SEQUENCE public.mcsm_nodes_id_seq,public.server_instances_id_seq TO ${nodesRole}`)
  await client.query(`GRANT SELECT(active_server_id) ON public.backup_jobs TO ${nodesRole}`)
  await client.query(`GRANT SELECT(${backupColumns}) ON public.backup_jobs TO ${nodesRole}`)
  await client.query(`GRANT INSERT ON public.backup_jobs TO ${nodesRole}`)
  await client.query(`GRANT UPDATE(status,message,finished_at,active_server_id) ON public.backup_jobs TO ${nodesRole}`)
}

async function main() {
  let phase = 'read provisioning configuration'
  let client: pg.Client | undefined
  try {
    const adminUrl = process.env.DATABASE_ADMIN_URL
    const authPassword = process.env.TS_AUTH_PASSWORD
    const nodesPassword = process.env.TS_NODES_PASSWORD
    if (!adminUrl || !authPassword || !nodesPassword) throw new Error('Database role provisioning configuration is required')
    const connection = new URL(adminUrl)
    if (!['postgres:', 'postgresql:'].includes(connection.protocol)) throw new Error('A PostgreSQL administrator URL is required')
    const databaseName = decodeURIComponent(connection.pathname.slice(1))
    client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 3000, application_name: 'mc-manager-role-provisioner' })
    phase = 'connect to the application database'
    await client.connect()
    await provisionRoles(client, databaseName, authPassword, nodesPassword, value => { phase = value })
  } catch (failure) {
    const code = typeof failure === 'object' && failure !== null && 'code' in failure && typeof failure.code === 'string' && /^[A-Z0-9_]{1,16}$/.test(failure.code)
      ? `, error code ${failure.code}` : ''
    const safeMessages = new Set([
      'Invalid database name',
      'Role passwords must be 64 lowercase hexadecimal characters',
      'A database administrator connection to the application database is required',
    ])
    const reason = failure instanceof Error && safeMessages.has(failure.message) ? `: ${failure.message}` : ''
    process.stderr.write(`Unable to provision TypeScript database roles during ${phase}${code}${reason}; verify the dedicated PostgreSQL database and secret configuration.\n`)
    process.exitCode = 1
  } finally {
    await client?.end().catch(() => {})
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  void main()
}
