import pg from 'pg'
import { decryptSecret, encryptSecret } from './fernet.js'
import { PanelError } from './panel.js'
import { McsManagerAdapter } from './mcsmanager-adapter.js'
import type { LifecycleAction } from './panel.js'
import { HttpFailure } from './users.js'
import type { components } from '../../frontend-react/src/api/schema.js'
type NodePublic = components['schemas']['NodePublic']
type Server = components['schemas']['ServerPublic']
type Detail = components['schemas']['ServerDetail']
type BackupPublic = components['schemas']['BackupPublic']
type BackupCapability = components['schemas']['BackupCapability']
type NodeRow = Omit<NodePublic, 'has_api_key'> & { api_key_encrypted: string }
type BackupRow = Omit<BackupPublic, 'created_at' | 'finished_at'> & { created_at: Date | string; finished_at: Date | string | null; active_server_id: number | null; deadline_at: Date | string }
export type NodeValues = { name?: string; base_url?: string; api_key?: string; is_enabled?: boolean }
const nodeColumns = 'id,name,base_url,api_key_encrypted,is_enabled,last_tested_at::text AS last_tested_at,last_test_status'
const serverColumns = 'id,node_id,remote_daemon_id,remote_instance_id,name,instance_type,reported_version,last_status'
const busy = { code: 'BACKUP_BUSY', message: '节点存在执行中或结果待确认的备份，请先在备份页刷新并核对任务。' }
function publicNode(row: NodeRow): NodePublic {
  let date = row.last_tested_at
  if (date) {
    const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d+))?\+00$/.exec(date)
    if (!match) throw new Error('Invalid node timestamp')
    date = `${match[1]}T${match[2]}${match[3] ? `.${match[3].padEnd(6, '0')}` : ''}Z`
  }
  return { id: row.id, name: row.name, base_url: row.base_url, is_enabled: row.is_enabled, has_api_key: !!row.api_key_encrypted, last_tested_at: date, last_test_status: row.last_test_status }
}
function publicBackup(row: BackupRow): BackupPublic {
  const date = (value: Date | string | null) => value === null ? null : typeof value === 'string'
    ? value.replace(' ', 'T').replace(/(\.\d+)?\+00(?::00)?$/, (_, fraction: string | undefined) => `${fraction ? `.${fraction.slice(1).padEnd(6, '0')}` : ''}Z`)
    : value.toISOString()
  return { id: row.id, server_id: row.server_id, status: row.status, archive: row.archive, directories: row.directories, message: row.message, created_at: date(row.created_at)!, finished_at: date(row.finished_at) }
}
function validBackupTarget(value: string): boolean {
  return [...value].length <= 128 && !['.', '..'].includes(value) && !value.startsWith('-') && !value.startsWith(' ') && !value.endsWith(' ') && !value.endsWith('.') && !/[\u0000-\u001f\u007f/\\:<>"'|?*&;$`!]/u.test(value)
}
function propertyValue(content: string, key: string): string | null {
  let value: string | null = null
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('#') || line.startsWith('!')) continue
    const match = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[=:]\\s*(.*)$`).exec(line)
    if (match) value = match[1].trim()
  }
  return value
}
function sameDirectories(left: unknown, right: string[]) {
  return Array.isArray(left) && left.length === right.length && left.every((value, index) => value === right[index])
}
function backupMessage(error: PanelError): string {
  const uncertain = ['REMOTE_TIMEOUT', 'REMOTE_UNREACHABLE', 'REMOTE_INVALID_RESPONSE', 'REMOTE_BACKUP_UNCONFIRMED'].includes(error.code)
    || error.code === 'REMOTE_HTTP_ERROR' && (error.statusCode ?? 0) >= 500
  return uncertain ? '未取得备份完成回执，请检查 MCSManager 文件任务及归档；不会自动重试。' : `备份失败：${error.message}`
}
export function nodesDatabase(connectionString: string, key: Buffer, fetchPanel: typeof fetch = fetch, lifecycle = false, commands=false, sharedGame=false, backups=false) {
  const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000, options: '-c timezone=UTC -c statement_timeout=5000', application_name: 'mc-manager-nodes-module' })
  pool.on('error', () => {})
  let writer: pg.PoolClient | undefined
  let tail: Promise<unknown> = Promise.resolve()
  const backupTasks = new Map<string, { task: Promise<void>; controller: AbortController }>()
  function transaction<T>(operation: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    // One module writer, including transactions that perform Panel reads. All
    // DML stays on the connection holding the module ownership lock.
    const next = tail.then(async () => {
      if (!writer) throw new Error('Node writer ownership required')
      const client = writer
      await client.query('BEGIN')
      try { const result = await operation(client); await client.query('COMMIT'); return result }
      catch (failure) { await client.query('ROLLBACK'); throw failure }
    })
    tail = next.catch(() => {})
    return next
  }
  const node = async (client: pg.PoolClient, id: number, exclusive = false) => {
    await client.query(`SELECT pg_advisory_xact_lock${exclusive ? '' : '_shared'}(736302,$1::integer)`, [id])
    const row = (await client.query<NodeRow>(`SELECT ${nodeColumns} FROM public.mcsm_nodes WHERE id=$1`, [id])).rows[0]
    if (!row) throw new HttpFailure(404, '节点不存在')
    return row
  }
  const panel = (row: NodeRow) => McsManagerAdapter.connect(row.id, row.base_url, decryptSecret(row.api_key_encrypted, key), fetchPanel)
  async function serverContext(client: pg.PoolClient, id: number) {
    let server = (await client.query<Server>(`SELECT ${serverColumns} FROM public.server_instances WHERE id=$1`, [id])).rows[0]
    if (!server) throw new HttpFailure(404, '服务器不存在')
    let row: NodeRow
    try { row = await node(client, server.node_id) } catch (failure) { if (failure instanceof HttpFailure && failure.status === 404) throw new HttpFailure(503, '服务器所属节点不可用'); throw failure }
    if (!row.is_enabled) throw new HttpFailure(503, '服务器所属节点不可用')
    server = (await client.query<Server>(`SELECT ${serverColumns} FROM public.server_instances WHERE id=$1`, [id])).rows[0]
    if (!server) throw new HttpFailure(404, '服务器不存在')
    return { server, row }
  }
  async function refresh(client: pg.PoolClient, server: Server, row: NodeRow): Promise<Detail> {
    const local: Detail = { ...server, node_name: row.name, current_players: null, max_players: null, remote_status: null, process_info: null, disk_usage: null, remote_error_code: null, remote_error_message: null }
    let remote
    try { remote = await panel(row).detail(server.remote_daemon_id, server.remote_instance_id) }
    catch (failure) { if (failure instanceof PanelError) return { ...local, remote_error_code: failure.code, remote_error_message: failure.message }; throw failure }
    await client.query('UPDATE public.server_instances SET name=$2,instance_type=$3,reported_version=$4,last_status=$5,last_synced_at=clock_timestamp() WHERE id=$1', [server.id, remote.name, remote.instance_type, remote.reported_version, remote.status])
    return { ...local, name: remote.name, instance_type: remote.instance_type, reported_version: remote.reported_version, last_status: remote.status, current_players: remote.current_players, max_players: remote.max_players, remote_status: remote.status, process_info: remote.process_info, disk_usage: remote.disk_usage }
  }
  async function backupCapabilityFor(server: Server, row: NodeRow, remote: McsManagerAdapter, status: string): Promise<BackupCapability> {
    try {
      const fileTaskCount = await remote.fileStatus(server.remote_daemon_id, server.remote_instance_id)
      const directories = (await remote.rootDirectories(server.remote_daemon_id, server.remote_instance_id)).filter(validBackupTarget)
      let suggested: string | null = null
      try { suggested = propertyValue(await remote.readGameFile(server.remote_daemon_id, server.remote_instance_id, '/server.properties'), 'level-name') }
      catch (failure) { if (!(failure instanceof PanelError)) throw failure }
      const suggestedDirectory = suggested && directories.includes(suggested) ? suggested : null
      if (fileTaskCount) return { available: false, state: 'busy', message: '实例正在执行文件任务，请等待完成后刷新。', directories, suggested_directory: null }
      if (status !== '0') return { available: false, state: 'stop_required', message: '请先停止服务器，再备份世界文件，以保证文件一致性。', directories, suggested_directory: suggestedDirectory }
      return { available: directories.length > 0, state: directories.length ? 'available' : 'unavailable', message: directories.length ? '文件接口可访问；可尝试 ZIP 备份，压缩是否成功以远端回执为准。' : '实例根目录中没有可备份的文件夹。', directories, suggested_directory: suggestedDirectory }
    } catch (failure) {
      if (!(failure instanceof PanelError)) throw failure
      const unsupported = [404, 405, 501].includes(failure.statusCode ?? 0)
      return { available: false, state: unsupported ? 'unsupported' : 'unavailable', message: unsupported ? '该节点未提供兼容的文件备份接口。' : `备份能力暂不可用：${failure.message}`, directories: [], suggested_directory: null }
    }
  }
  async function reconcileBackup(client: pg.PoolClient, job: BackupRow, remote: McsManagerAdapter, daemon: string, instance: string) {
    const expired = Date.now() > new Date(job.deadline_at).getTime()
    if (['queued', 'running'].includes(job.status) && expired) {
      job.status = 'unknown'
      job.message = '任务等待超过时限或后端曾中断，备份结果未知；请在 MCSManager 中检查归档。'
      job.finished_at = new Date()
      await client.query(`UPDATE public.backup_jobs SET status='unknown',message=$2,finished_at=clock_timestamp() WHERE id=$1 AND active_server_id IS NOT NULL`, [job.id, job.message])
    }
    if (job.status === 'unknown' && job.active_server_id !== null) {
      try {
        if (await remote.fileStatus(daemon, instance) === 0) {
          job.active_server_id = null
          job.message = '远端已无文件任务，备份结果仍未知；请检查归档完整性后决定是否重新备份。'
          await client.query('UPDATE public.backup_jobs SET active_server_id=NULL,message=$2 WHERE id=$1 AND status=\'unknown\' AND active_server_id IS NOT NULL', [job.id, job.message])
        }
      } catch (failure) { if (!(failure instanceof PanelError)) throw failure }
    }
  }
  async function finishOnConnection(client: pg.PoolClient, id: string, status: 'succeeded' | 'failed' | 'unknown', message: string, release: boolean) {
    await client.query(`UPDATE public.backup_jobs SET status=$2,message=$3,finished_at=clock_timestamp(),active_server_id=CASE WHEN $4 THEN NULL ELSE active_server_id END WHERE id=$1 AND status='running' AND active_server_id IS NOT NULL`, [id, status, message, release])
  }
  function startBackup(id: string, serverId: number, daemon: string, instance: string, archive: string, directories: string[]) {
    if (backupTasks.has(id)) return
    const controller = new AbortController()
    const task = (async () => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL statement_timeout=0')
        const server = await client.query<Server>(`SELECT ${serverColumns} FROM public.server_instances WHERE id=$1`, [serverId])
        if (!server.rowCount) { await client.query('ROLLBACK'); return }
        await client.query('SELECT pg_advisory_xact_lock_shared(736302,$1::integer)', [server.rows[0].node_id])
        await client.query('SELECT pg_advisory_xact_lock(736303,$1::integer)', [serverId])
        const state = await client.query(`UPDATE public.backup_jobs SET status='running',message='正在请求 MCSManager 压缩，等待远端完成回执。' WHERE id=$1 AND status='queued' AND active_server_id=$2 RETURNING id`, [id, serverId])
        if (!state.rowCount) { await client.query('ROLLBACK'); return }
        // Publish running before the remote ZIP request, which can take many
        // minutes. active_server_id remains set, so lifecycle and deletion
        // requests still reject the instance after this transaction releases
        // its advisory lock.
        await client.query('COMMIT')
        await client.query('BEGIN')
        await client.query('SET LOCAL statement_timeout=0')
        const nodeRow = await client.query<NodeRow>(`SELECT ${nodeColumns} FROM public.mcsm_nodes WHERE id=$1 AND is_enabled`, [server.rows[0].node_id])
        if (!server.rowCount || !nodeRow.rowCount) {
          await finishOnConnection(client, id, 'failed', '备份开始前实例或所属节点已不可用，未发送压缩请求。', true)
          await client.query('COMMIT')
          return
        }
        const remote = panel(nodeRow.rows[0])
        const detail = await remote.detail(daemon, instance)
        if (detail.status !== '0') {
          await finishOnConnection(client, id, 'failed', '备份开始前实例已不再停止，未发送压缩请求。', true)
          await client.query('COMMIT')
          return
        }
        if (await remote.fileStatus(daemon, instance)) {
          await finishOnConnection(client, id, 'failed', '备份开始前出现其他文件任务，未发送压缩请求。', true)
          await client.query('COMMIT')
          return
        }
        await remote.compressBackup(daemon, instance, archive, directories, controller.signal)
        await finishOnConnection(client, id, 'succeeded', 'MCSManager 已确认 ZIP 压缩完成，文件保存在远端实例根目录。', true)
        await client.query('COMMIT')
      } catch (failure) {
        await client.query('ROLLBACK').catch(() => {})
        await client.query('BEGIN').catch(() => {})
        const message = failure instanceof PanelError ? backupMessage(failure) : '后端任务异常，备份结果未知；请在 MCSManager 中核对。'
        const code = failure instanceof PanelError ? failure.code : 'REMOTE_UNCONFIRMED'
        const uncertain = ['REMOTE_TIMEOUT', 'REMOTE_UNREACHABLE', 'REMOTE_INVALID_RESPONSE', 'REMOTE_BACKUP_UNCONFIRMED'].includes(code)
          || code === 'REMOTE_HTTP_ERROR' && !!(failure as PanelError).statusCode && (failure as PanelError).statusCode! >= 500
        await client.query(`UPDATE public.backup_jobs SET status=$2,message=$3,finished_at=clock_timestamp(),active_server_id=CASE WHEN $4 THEN NULL ELSE active_server_id END WHERE id=$1 AND status='running' AND active_server_id IS NOT NULL`, [id, uncertain ? 'unknown' : 'failed', message, !uncertain])
        await client.query('COMMIT')
      } finally { client.release() }
    })().catch(async () => {
      const client = await pool.connect()
      try { await client.query(`UPDATE public.backup_jobs SET status='unknown',message='后端任务异常，备份结果未知；请在 MCSManager 中核对。',finished_at=clock_timestamp() WHERE id=$1 AND active_server_id IS NOT NULL AND status IN ('queued','running')`, [id]) }
      finally { client.release() }
    }).finally(() => { backupTasks.delete(id) })
    backupTasks.set(id, { task, controller })
  }
  return {
    async checkRole() {
      const result = await pool.query<{ unsafe: boolean }>(`SELECT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls
        OR has_schema_privilege(current_user,'public','CREATE')
        OR NOT has_table_privilege(current_user,'public.mcsm_nodes','SELECT')
        OR NOT has_table_privilege(current_user,'public.mcsm_nodes','INSERT')
        OR NOT has_table_privilege(current_user,'public.mcsm_nodes','UPDATE')
        OR NOT has_table_privilege(current_user,'public.mcsm_nodes','DELETE')
        OR NOT has_table_privilege(current_user,'public.server_instances','SELECT')
        OR NOT has_table_privilege(current_user,'public.server_instances','INSERT')
        OR NOT has_table_privilege(current_user,'public.server_instances','UPDATE')
        OR NOT has_sequence_privilege(current_user,'public.mcsm_nodes_id_seq','USAGE')
        OR NOT has_sequence_privilege(current_user,'public.server_instances_id_seq','USAGE')
        OR has_table_privilege(current_user,'public.users','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(current_user,'public.users','INSERT,UPDATE,REFERENCES')
        OR ${backups ? "NOT has_table_privilege(current_user,'public.backup_jobs','INSERT') OR has_table_privilege(current_user,'public.backup_jobs','DELETE,TRUNCATE,REFERENCES,TRIGGER') OR NOT (has_column_privilege(current_user,'public.backup_jobs','id','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','server_id','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','active_server_id','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','status','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','archive','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','directories','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','message','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','created_at','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','finished_at','SELECT') AND has_column_privilege(current_user,'public.backup_jobs','deadline_at','SELECT')) OR NOT has_column_privilege(current_user,'public.backup_jobs','status','UPDATE') OR NOT has_column_privilege(current_user,'public.backup_jobs','message','UPDATE') OR NOT has_column_privilege(current_user,'public.backup_jobs','finished_at','UPDATE') OR NOT has_column_privilege(current_user,'public.backup_jobs','active_server_id','UPDATE')" : "has_table_privilege(current_user,'public.backup_jobs','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,'public.backup_jobs','INSERT,UPDATE,REFERENCES')"}
        OR has_table_privilege(current_user,'public.mcsm_nodes','TRUNCATE,REFERENCES,TRIGGER')
        OR has_table_privilege(current_user,'public.server_instances','DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR NOT has_column_privilege(current_user,'public.backup_jobs','active_server_id','SELECT')) AS unsafe
        FROM pg_roles WHERE rolname=current_user`)
      if (result.rows.length !== 1 || result.rows[0].unsafe) throw new Error('A dedicated nodes-only writer role is required')
    },
    async acquireWriter() {
      writer = await pool.connect()
      if (!(await writer.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(736301,4) AS locked')).rows[0].locked) { writer.release(); writer = undefined; throw new Error('Node writer already running') }
      if (lifecycle && !(await writer.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(736301,5) AS locked')).rows[0].locked) {
        await writer.query('SELECT pg_advisory_unlock(736301,4)'); writer.release(); writer = undefined
        throw new Error('Lifecycle executor already running')
      }
      writer.on('error', () => { process.exitCode = 1; process.kill(process.pid, 'SIGTERM') })
      if(sharedGame && !(await writer.query<{locked:boolean}>('SELECT pg_try_advisory_lock(736301,7) AS locked')).rows[0].locked) {
        if(lifecycle) await writer.query('SELECT pg_advisory_unlock(736301,5)')
        await writer.query('SELECT pg_advisory_unlock(736301,4)');writer.release();writer=undefined;throw new Error('Shared game executor already running')
      }
      if(commands && !(await writer.query<{locked:boolean}>('SELECT pg_try_advisory_lock(736301,6) AS locked')).rows[0].locked) {
        if(lifecycle) await writer.query('SELECT pg_advisory_unlock(736301,5)')
        await writer.query('SELECT pg_advisory_unlock(736301,4)');writer.release();writer=undefined;throw new Error('Game command executor already running')
      }
      if (backups && !(await writer.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(736301,8) AS locked')).rows[0].locked) {
        if (sharedGame) await writer.query('SELECT pg_advisory_unlock(736301,7)')
        if (commands) await writer.query('SELECT pg_advisory_unlock(736301,6)')
        if (lifecycle) await writer.query('SELECT pg_advisory_unlock(736301,5)')
        await writer.query('SELECT pg_advisory_unlock(736301,4)'); writer.release(); writer = undefined
        throw new Error('Backup task owner already running')
      }
      if (backups) await pool.query(`UPDATE public.backup_jobs SET status='unknown',message='后端进程已中断，备份结果未知；请在 MCSManager 中检查任务和归档。',finished_at=clock_timestamp() WHERE active_server_id IS NOT NULL AND status IN ('queued','running')`)
    },
    async listNodes() { return (await pool.query<NodeRow>(`SELECT ${nodeColumns} FROM public.mcsm_nodes ORDER BY id`)).rows.map(publicNode) },
    async createNode(values: NodeValues) {
      return transaction(async client => publicNode((await client.query<NodeRow>(`INSERT INTO public.mcsm_nodes(name,base_url,api_key_encrypted,is_enabled) VALUES($1,$2,$3,$4) RETURNING ${nodeColumns}`, [values.name, values.base_url, encryptSecret(values.api_key!, key), values.is_enabled ?? true])).rows[0]))
    },
    async updateNode(id: number, values: NodeValues) {
      return transaction(async client => {
        const row = await node(client, id, true)
        const entries = Object.entries(values).map(([name, value]) => name === 'api_key' ? ['api_key_encrypted', encryptSecret(String(value), key)] : [name, value]).filter(([name, value]) => row[name as keyof NodeRow] !== value)
        if (!entries.length) return publicNode(row)
        if (entries.some(([name]) => !['name', 'base_url', 'api_key_encrypted', 'is_enabled'].includes(String(name)))) throw new Error('Invalid node update')
        return publicNode((await client.query<NodeRow>(`UPDATE public.mcsm_nodes SET ${entries.map(([name], index) => `${name}=$${index + 2}`).join(',')},updated_at=now() WHERE id=$1 RETURNING ${nodeColumns}`, [id, ...entries.map(([, value]) => value)])).rows[0])
      })
    },
    async deleteNode(id: number) {
      return transaction(async client => {
        const active = await client.query('SELECT 1 FROM public.backup_jobs j JOIN public.server_instances s ON s.id=j.active_server_id WHERE s.node_id=$1 LIMIT 1', [id])
        if (active.rowCount) throw new HttpFailure(409, busy)
        await node(client, id, true)
        const rechecked = await client.query('SELECT 1 FROM public.backup_jobs j JOIN public.server_instances s ON s.id=j.active_server_id WHERE s.node_id=$1 LIMIT 1', [id])
        if (rechecked.rowCount) throw new HttpFailure(409, busy)
        await client.query('DELETE FROM public.mcsm_nodes WHERE id=$1', [id])
      })
    },
    async testNode(id: number) {
      const result = await transaction(async client => {
        const row = await node(client, id)
        await client.query('UPDATE public.mcsm_nodes SET last_tested_at=clock_timestamp() WHERE id=$1', [id])
        let result; let error: PanelError | undefined
        try { result = await panel(row).test() } catch (failure) { if (!(failure instanceof PanelError)) throw failure; error = failure }
        const updated = (await client.query<NodeRow>(`UPDATE public.mcsm_nodes SET last_test_status=$2,updated_at=now() WHERE id=$1 RETURNING ${nodeColumns}`, [id, error ? 'failed' : 'success'])).rows[0]
        return { node: publicNode(updated), result, error }
      })
      if (result.error) throw new HttpFailure(502, { code: result.error.code, message: result.error.message })
      return { node: result.node, ...result.result! }
    },
    async syncNode(id: number) {
      return transaction(async client => {
        const row = await node(client, id)
        let remote
        try { remote = await panel(row).instances() } catch (failure) { if (failure instanceof PanelError) throw new HttpFailure(502, { code: failure.code, message: failure.message }); throw failure }
        const byKey = new Map(remote.map(row => [JSON.stringify([row.daemon_id, row.instance_id]), row]))
        const saved = new Map<string, Server>()
        for (const [identity, value] of byKey) {
          const existing = (await client.query<{ id: number }>('SELECT id FROM public.server_instances WHERE node_id=$1 AND remote_daemon_id=$2 AND remote_instance_id=$3', [id, value.daemon_id, value.instance_id])).rows[0]
          const result = existing
            ? await client.query<Server>(`UPDATE public.server_instances SET name=$2,last_status=$3,reported_version=$4,last_synced_at=clock_timestamp() WHERE id=$1 RETURNING ${serverColumns}`, [existing.id, value.name, value.status, value.reported_version])
            : await client.query<Server>(`INSERT INTO public.server_instances(node_id,remote_daemon_id,remote_instance_id,name,last_status,reported_version,last_synced_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()) RETURNING ${serverColumns}`, [id, value.daemon_id, value.instance_id, value.name, value.status, value.reported_version])
          saved.set(identity, result.rows[0])
        }
        return remote.map(row => saved.get(JSON.stringify([row.daemon_id, row.instance_id]))!)
      })
    },
    async command(id:number,spec:import('./commands.js').CommandSpec) {
      if(!commands) throw new Error('Game command ownership required')
      return transaction(async client=>{
        const {server,row}=await serverContext(client,id)
        try {
          const remote=await panel(row).detail(server.remote_daemon_id,server.remote_instance_id)
          if(remote.status!=='3') throw new HttpFailure(409,{code:'SERVER_NOT_RUNNING',message:'服务器未处于运行状态，请启动并等待 Minecraft 就绪。'})
          if(spec.category) {
            const data=await (await import('./catalog.js')).versionCatalog().load(remote.reported_version)
            if(!data.available) throw new HttpFailure(422,{code:'VERSION_DATA_UNAVAILABLE',message:data.message||'版本数据不可用'})
            const entry=data[spec.category]?.find(value=>value.id===spec.resource)
            if(!entry) throw new HttpFailure(422,{code:'RESOURCE_NOT_SUPPORTED',message:spec.resource+' 不在目标版本 '+data.version+' 的 '+spec.category+' 数据中'})
            if(spec.level!==undefined && spec.level>entry.max_level!) throw new HttpFailure(422,{code:'INVALID_COMMAND_ARGUMENT',message:'目标版本该效果等级不能超过 '+entry.max_level})
          }
          await panel(row).gameCommand(server.remote_daemon_id,server.remote_instance_id,spec.command)
        } catch(failure) {if(failure instanceof PanelError) throw new HttpFailure(502,{code:failure.code,message:failure.message});throw failure}
        return {success:true,command:spec.command,output:null,message:'命令已发送；Minecraft 执行结果请以服务器输出为准。'}
      })
    },
    async remoteDetail(id: number) {
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        try { return await panel(row).detail(server.remote_daemon_id, server.remote_instance_id) }
        catch (failure) { if (failure instanceof PanelError) throw new HttpFailure(502, { code: failure.code, message: failure.message }); throw failure }
      })
    },
    async sharedGame<T>(id: number, operation: (context: import('./shared-game.js').SharedContext) => Promise<T>): Promise<T> {
      if (!sharedGame) throw new Error('Shared game ownership required')
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        const remote = panel(row)
        try {
          const detail = await remote.detail(server.remote_daemon_id, server.remote_instance_id)
          return await operation({ identity: [row.base_url, server.remote_daemon_id, server.remote_instance_id], status: detail.status, version: detail.reported_version, cachedVersion: server.reported_version,
            currentPlayers: detail.current_players, maxPlayers: detail.max_players,
            transport: { outputLog: signal => remote.outputLog(server.remote_daemon_id, server.remote_instance_id, signal), send: (command,signal) => remote.gameCommand(server.remote_daemon_id, server.remote_instance_id, command,signal) },
            readFile: target => remote.readGameFile(server.remote_daemon_id, server.remote_instance_id, target) })
        } catch (error) { if (error instanceof PanelError) throw new HttpFailure(502, { code: error.code, message: error.message }); throw error }
      })
    },
    async detail(id: number): Promise<Detail> {
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        return refresh(client, server, row)
      })
    },
    async lifecycle(id: number, action: LifecycleAction): Promise<components['schemas']['ServerOperationResult']> {
      if (!lifecycle) throw new Error('Lifecycle ownership required')
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        await client.query('SET LOCAL statement_timeout=0')
        if (['start', 'restart'].includes(action) && (await client.query('SELECT 1 FROM public.backup_jobs WHERE active_server_id=$1 LIMIT 1', [id])).rowCount) {
          throw new HttpFailure(409, { code: 'BACKUP_BUSY', message: '备份正在执行或结果待确认，请先在备份页刷新并核对任务。' })
        }
        await client.query('SELECT pg_advisory_xact_lock(736303,$1::integer)', [id])
        if (['start', 'restart'].includes(action) && (await client.query('SELECT 1 FROM public.backup_jobs WHERE active_server_id=$1 LIMIT 1', [id])).rowCount) {
          throw new HttpFailure(409, { code: 'BACKUP_BUSY', message: '备份正在执行或结果待确认，请先在备份页刷新并核对任务。' })
        }
        let result
        try { result = await panel(row).lifecycle(server.remote_daemon_id, server.remote_instance_id, action) }
        catch (failure) { if (failure instanceof PanelError) throw new HttpFailure(502, { code: failure.code, message: failure.message }); throw failure }
        return { ...result, action, server: await refresh(client, server, row) }
      })
    },
    async backupCapability(id: number): Promise<BackupCapability> {
      if (!backups) throw new Error('Backup task ownership required')
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        const remote = panel(row)
        let detail
        try { detail = await remote.detail(server.remote_daemon_id, server.remote_instance_id) }
        catch (failure) { if (failure instanceof PanelError) throw new HttpFailure(502, { code: failure.code, message: failure.message }); throw failure }
        return backupCapabilityFor(server, row, remote, detail.status)
      })
    },
    async listBackups(id: number): Promise<BackupPublic[]> {
      if (!backups) throw new Error('Backup task ownership required')
      return transaction(async client => {
        await serverContext(client, id)
        return (await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE server_id=$1 ORDER BY created_at DESC LIMIT 50`, [id])).rows.map(publicBackup)
      })
    },
    async getBackup(id: number, jobId: string): Promise<BackupPublic> {
      if (!backups) throw new Error('Backup task ownership required')
      return transaction(async client => {
        const { server, row } = await serverContext(client, id)
        const job = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE id=$1`, [jobId])
        if (!job.rowCount || job.rows[0].server_id !== id) throw new HttpFailure(404, '备份任务不存在')
        const current = job.rows[0]
        const lock = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_xact_lock(736303,$1::integer) AS locked', [id])
        if (!lock.rows[0].locked && current.active_server_id !== null) return publicBackup(current)
        await reconcileBackup(client, current, panel(row), server.remote_daemon_id, server.remote_instance_id)
        const refreshed = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE id=$1`, [jobId])
        return publicBackup(refreshed.rows[0])
      })
    },
    async createBackup(id: number, requestId: string, directories: string[]): Promise<BackupPublic> {
      if (!backups) throw new Error('Backup task ownership required')
      const result = await transaction(async client => {
        const { server, row } = await serverContext(client, id)
        await client.query('SET LOCAL statement_timeout=0')
        await client.query('SELECT pg_advisory_xact_lock(736304,hashtext($1))', [requestId])
        const existing = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE id=$1`, [requestId])
        if (existing.rowCount) {
          if (existing.rows[0].server_id !== id || !sameDirectories(existing.rows[0].directories, directories)) throw new HttpFailure(409, { code: 'BACKUP_REQUEST_CONFLICT', message: '备份请求 ID 已被其他操作使用。' })
          return { job: publicBackup(existing.rows[0]), created: false }
        }
        const activeBeforeLock = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE active_server_id=$1`, [id])
        if (activeBeforeLock.rowCount && ['queued', 'running'].includes(activeBeforeLock.rows[0].status)) return { blocked: { code: 'BACKUP_BUSY', message: '该实例已有备份任务或结果待确认，请刷新任务状态。' }, job: publicBackup(activeBeforeLock.rows[0]) }
        await client.query('SELECT pg_advisory_xact_lock(736303,$1::integer)', [id])
        const duplicateAfterLock = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE id=$1`, [requestId])
        if (duplicateAfterLock.rowCount) {
          if (duplicateAfterLock.rows[0].server_id !== id || !sameDirectories(duplicateAfterLock.rows[0].directories, directories)) throw new HttpFailure(409, { code: 'BACKUP_REQUEST_CONFLICT', message: '备份请求 ID 已被其他操作使用。' })
          return { job: publicBackup(duplicateAfterLock.rows[0]), created: false }
        }
        const remote = panel(row)
        const active = await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE active_server_id=$1`, [id])
        let blocked: { status?: number; code: string; message: string } | undefined
        if (active.rowCount) {
          await reconcileBackup(client, active.rows[0], remote, server.remote_daemon_id, server.remote_instance_id)
          if (active.rows[0].active_server_id !== null) blocked = { code: 'BACKUP_BUSY', message: '该实例已有备份任务或结果待确认，请刷新任务状态。' }
        }
        if (!blocked) {
          let detail
          try { detail = await remote.detail(server.remote_daemon_id, server.remote_instance_id) }
          catch (failure) { if (failure instanceof PanelError) throw new HttpFailure(502, { code: failure.code, message: failure.message }); throw failure }
          const capability = await backupCapabilityFor(server, row, remote, detail.status)
          if (!capability.available) blocked = { code: 'BACKUP_UNAVAILABLE', message: capability.message }
          else if (!directories.every(directory => capability.directories?.includes(directory))) blocked = { status: 422, code: 'INVALID_BACKUP_TARGET', message: '备份目录不存在，请刷新可选目录。' }
        }
        if (blocked) return { blocked, job: active.rowCount ? publicBackup((await client.query<BackupRow>(`SELECT id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at FROM public.backup_jobs WHERE id=$1`, [active.rows[0].id])).rows[0]) : undefined }
        const created = await client.query<BackupRow>(`INSERT INTO public.backup_jobs(id,server_id,active_server_id,status,archive,directories,message,created_at,deadline_at) VALUES($1,$2,$2,'queued',$3,$4,$5,clock_timestamp(),clock_timestamp()+interval '1860 seconds') RETURNING id,server_id,status,archive,directories,message,created_at::text AS created_at,finished_at::text AS finished_at,active_server_id,deadline_at::text AS deadline_at`, [requestId, id, `/mc-manager-backup-${requestId}.zip`, JSON.stringify(directories), '备份任务已创建，等待执行。'])
        return { job: publicBackup(created.rows[0]), created: true, daemon: server.remote_daemon_id, instance: server.remote_instance_id, archive: created.rows[0].archive }
      })
      if (result.blocked) {
        const { status = 409, ...detail } = result.blocked
        throw new HttpFailure(status, detail)
      }
      if (result.created) startBackup(requestId, id, result.daemon!, result.instance!, result.archive!, directories)
      return result.job!
    },
    async close() {
      for (const entry of backupTasks.values()) entry.controller.abort()
      await Promise.all([...backupTasks.values()].map(entry => entry.task))
      await tail
      if (writer) {
        if (backups) await writer.query('SELECT pg_advisory_unlock(736301,8)')
        if(sharedGame) await writer.query('SELECT pg_advisory_unlock(736301,7)')
        if(commands) await writer.query('SELECT pg_advisory_unlock(736301,6)')
        if (lifecycle) await writer.query('SELECT pg_advisory_unlock(736301,5)')
        await writer.query('SELECT pg_advisory_unlock(736301,4)'); writer.release(); writer = undefined
      }
      await pool.end()
    },
  }
}
export type NodesStore = ReturnType<typeof nodesDatabase>
