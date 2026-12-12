import pg from 'pg'
import { decryptSecret, encryptSecret } from './fernet.js'
import { PanelClient, PanelError } from './panel.js'
import type { LifecycleAction } from './panel.js'
import { HttpFailure } from './users.js'
import type { components } from '../../frontend-react/src/api/schema.js'
type NodePublic = components['schemas']['NodePublic']
type Server = components['schemas']['ServerPublic']
type Detail = components['schemas']['ServerDetail']
type NodeRow = Omit<NodePublic, 'has_api_key'> & { api_key_encrypted: string }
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
export function nodesDatabase(connectionString: string, key: Buffer, fetchPanel: typeof fetch = fetch, lifecycle = false, commands=false, sharedGame=false) {
  const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 3000, options: '-c timezone=UTC -c statement_timeout=5000', application_name: 'mc-manager-nodes-module' })
  pool.on('error', () => {})
  let writer: pg.PoolClient | undefined
  let tail: Promise<unknown> = Promise.resolve()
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
  const panel = (row: NodeRow) => new PanelClient(row.base_url, decryptSecret(row.api_key_encrypted, key), fetchPanel)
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
        OR has_table_privilege(current_user,'public.backup_jobs','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(current_user,'public.backup_jobs','INSERT,UPDATE,REFERENCES')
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
        await node(client, id, true)
        const active = await client.query('SELECT 1 FROM public.backup_jobs j JOIN public.server_instances s ON s.id=j.active_server_id WHERE s.node_id=$1 LIMIT 1', [id])
        if (active.rowCount) throw new HttpFailure(409, busy)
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
    async close() { await tail; if (writer) { if(sharedGame) await writer.query('SELECT pg_advisory_unlock(736301,7)'); if(commands) await writer.query('SELECT pg_advisory_unlock(736301,6)'); if (lifecycle) await writer.query('SELECT pg_advisory_unlock(736301,5)'); await writer.query('SELECT pg_advisory_unlock(736301,4)'); writer.release(); writer = undefined }; await pool.end() },
  }
}
export type NodesStore = ReturnType<typeof nodesDatabase>
