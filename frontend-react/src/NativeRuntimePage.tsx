import { NativeFiles } from './NativeFiles'
import { NativeCatalog } from './NativeCatalog'
import { NativeInstallWizard } from './NativeInstallWizard'
import { NativeConsole } from './NativeConsole'
import { confirmAction } from './ConfirmDialog'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ApiError, getNativeBackups, getNativeBackupSchedule, setNativeBackupSchedule, getNativeInstance, getNativeLogs, getNativePlayers, getNativeWhitelist, updateNativeWhitelist, getNativeGamerule, setNativeGamerule, getNativeRuntimeHealth, listNativeInstances, registerNativeInstance, runNativeAction, type NativeWhitelist, type NativeGamerule, type NativeBackup, type NativeBackupSchedule, type NativeInstance, type NativeLogPage, type NativePlayers, type NativeRuntimeHealth, type User } from './api/client'

const stateLabels: Record<string, string> = { unknown: '未知', stopped: '已停止', starting: '启动中', running: '运行中', stopping: '停止中', failed: '失败', 'recovery-required': '需要恢复' }
const unavailableText = '原生运行时尚未启用。请运维人员配置并启用 NATIVE_RUNTIME_URL 与 NATIVE_RUNTIME_TOKEN；此页面不会转发到旧 MCSManager 实例。'
const errorText = (failure: unknown) => failure instanceof ApiError ? `${failure.status === 403 ? '权限不足：' : ''}${failure.message}${failure.requestId ? `（请求编号：${failure.requestId}）` : ''}` : '请求失败，请查看连接状态后再操作。'

export function NativeRuntimePage({ user, onExpired }: { user: User; onExpired?: () => void }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [health, setHealth] = useState<NativeRuntimeHealth | null>(null)
  const [instances, setInstances] = useState<NativeInstance[] | null>(null)
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get('instance') || '')
  const [detail, setDetail] = useState<NativeInstance | null>(null)
  const [logs, setLogs] = useState<NativeLogPage | null>(null)
  const [players, setPlayers] = useState<NativePlayers | null>(null)
  const [whitelist, setWhitelist] = useState<NativeWhitelist | null>(null)
  const [ruleState, setRuleState] = useState<NativeGamerule | null>(null)
  const [metrics,setMetrics]=useState<{cpu:number|null;rss:number|null}>({cpu:null,rss:null})
  const [backups, setBackups] = useState<NativeBackup[] | null>(null)
  const [backupSchedule, setBackupSchedule] = useState<NativeBackupSchedule | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const selection = useRef(selectedId)
  selection.current = selectedId
  const detailGeneration = useRef(0)
  const commandHistory=useRef<string[]>([])
  const commandIndex=useRef(-1)
  const alive = useRef(true)
  const isExpired = (failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) { onExpired?.(); return true }
    return false
  }

  async function refreshList() {
    setLoading(true); setError('')
    try {
      const runtime = await getNativeRuntimeHealth()
      if (!alive.current) return
      setHealth(runtime)
      const values = await listNativeInstances()
      if (!alive.current) return
      setInstances(values)
      if (selectedId && !values.some(instance => instance.id === selectedId)) {
        setSelectedId(''); setDetail(null); setLogs(null); setPlayers(null); setBackups(null)
      }
    } catch (failure) {
      if (!alive.current || isExpired(failure)) return
      setHealth(null); setInstances(null)
      setError(failure instanceof ApiError && failure.status === 404 ? unavailableText
        : failure instanceof ApiError && failure.status === 403 ? errorText(failure)
          : `原生运行服务当前不可用。${errorText(failure)}`)
    } finally { setLoading(false) }
  }

  async function refreshDetails(id = selectedId) {
    if (!id) return
    const ticket = ++detailGeneration.current
    setLoading(true)
    const current = getNativeInstance(id)
    let rechecked: NativeInstance | undefined
    const online = current.then(async instance => {
      if (instance.state !== 'running' || !instance.ready || selection.current !== id || ticket !== detailGeneration.current) return null
      try { return await getNativePlayers(id) }
      catch (failure) {
        if (failure instanceof ApiError && failure.status === 409) {
          const latest = await getNativeInstance(id)
          if (latest.state !== 'running' || !latest.ready) { rechecked = latest; return null }
        }
        throw failure
      }
    })
    const result = await Promise.allSettled([current, getNativeLogs(id), online, getNativeBackups(id), getNativeWhitelist(id), getNativeBackupSchedule(id)])
    if (!alive.current || ticket !== detailGeneration.current || selection.current !== id) return
    const [instance, logPage, playerList, backupList, whitelistState, backupScheduleState] = result
    setDetail(rechecked ?? (instance.status === 'fulfilled' ? instance.value : null))
    setLogs(logPage.status === 'fulfilled' ? logPage.value : null)
    setPlayers(playerList.status === 'fulfilled' ? playerList.value : null)
    setBackups(backupList.status === 'fulfilled' ? backupList.value : null)
    setWhitelist(whitelistState.status === 'fulfilled' ? whitelistState.value : null)
    setBackupSchedule(backupScheduleState.status === 'fulfilled' ? backupScheduleState.value : null)
    for (const value of result) if (value.status === 'rejected') isExpired(value.reason)
    const failed = result.find(value => value.status === 'rejected')
    if (failed?.status === 'rejected') setError(errorText(failed.reason))
    else setError('')
    setLoading(false)
  }

  useEffect(() => { alive.current = true; void refreshList(); return () => { alive.current = false } }, [])
  useEffect(() => { setSelectedId(new URLSearchParams(location.search).get('instance') || '') }, [location.search])
  useEffect(() => {
    setDetail(null); setLogs(null); setPlayers(null); setBackups(null); setMetrics({cpu:null,rss:null})
    if (selectedId) void refreshDetails(selectedId)
    return () => { detailGeneration.current++ }
  }, [selectedId])

  async function act(action: 'start' | 'stop' | 'restart' | 'command' | 'backups' | 'restore', extra: { command?: string; backup_id?: string } = {}) {
    if (!selectedId || busy || loading || !detail || user.role !== 'admin') return
    const instanceName = detail?.name || selectedId
    const description = action === 'start' ? '\u542f\u52a8' : action === 'stop' ? '\u505c\u6b62' : action === 'restart' ? '\u91cd\u542f' : action === 'command' ? `\u53d1\u9001\u5355\u6761\u547d\u4ee4\u201c${extra.command}\u201d` : action === 'backups' ? '\u521b\u5efa\u5907\u4efd' : action === 'restore' ? `\u6062\u590d\u5907\u4efd ${extra.backup_id}` : '\u6267\u884c\u64cd\u4f5c'
    if (!await confirmAction(`确认在原生实例“${instanceName}”（ID ${selectedId}）执行：${description}？${action === 'restore' ? '恢复将覆盖实例目录中的全部文件，必须先停服。' : action === 'backups' ? '创建整个实例目录的停服快照，必须先停服。' : '此操作将发送给原生运行时。'}`)) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      const receipt = await runNativeAction(selectedId, action, extra)
      if (!receipt.success) throw new ApiError(502, 'RESULT_UNKNOWN', '未取得可靠操作回执。', null, null)
      setNotice(`${description}请求已提交。${action === 'command' ? '仅确认命令已发送，请查看游戏日志核对执行结果。' : ''}`)
      await refreshDetails(selectedId)
      await refreshList()
    } catch (failure) {
      if (isExpired(failure)) return
      const uncertain = failure instanceof ApiError && (failure.status === 0 || failure.status >= 500 || failure.code === 'RESULT_UNKNOWN')
      setActionError(`${errorText(failure)}${uncertain ? ' 写操作结果可能尚未确认；请先手动刷新实例状态，再决定是否发起新操作。系统没有自动重试。' : ''}`)
    } finally { setBusy(false) }
  }

  async function saveBackupSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedId || busy || user.role !== 'admin') return
    const form = new FormData(event.currentTarget)
    setBusy(true); setActionError(''); setNotice('')
    try {
      const result = await setNativeBackupSchedule(selectedId, { enabled: form.get('enabled') === 'on', interval_hours: Number(form.get('interval_hours')), retention: Number(form.get('retention')) })
      setBackupSchedule(result); setNotice('Automatic backup schedule saved. Running servers will be stopped for a consistent snapshot and restarted afterward.')
    } catch (failure) { if (!isExpired(failure)) setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }

  async function manageWhitelist(action: 'on'|'off'|'reload'|'add'|'remove', player?: string) {
    if (!selectedId || busy || user.role !== 'admin') return
    setBusy(true); setActionError(''); setNotice('')
    try { const result = await updateNativeWhitelist(selectedId, action, player); if (!result.success) throw new ApiError(502, 'RESULT_UNKNOWN', 'Whitelist action unconfirmed', null, null); setNotice('Whitelist action submitted; the list below shows the saved file state.'); setWhitelist(await getNativeWhitelist(selectedId)) }
    catch (failure) { if (!isExpired(failure)) setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }
  async function queryRule(name: string, value?: string) {
    if (!selectedId) return
    setBusy(true); setActionError('')
    try { const result = value === undefined ? await getNativeGamerule(selectedId, name) : await setNativeGamerule(selectedId, name, value); setRuleState(result); setNotice(`Server confirmed ${result.name} = ${result.value}`) }
    catch (failure) { setRuleState(null); if (!isExpired(failure)) setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || user.role !== 'admin') return
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const value = { id: String(form.get('id')).trim(), name: String(form.get('name')).trim(), jar: String(form.get('jar')).trim(), memory_mb: Number(form.get('memory_mb')) }
    if (!await confirmAction(`确认登记已有目录中的原生实例“${value.name}”（ID ${value.id}）？这会登记其服务器 JAR 与内存配置，不会创建目录。`)) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      const receipt = await registerNativeInstance({ ...value, confirm: true })
      if (!receipt.success) throw new ApiError(502, 'RESULT_UNKNOWN', '未取得可靠登记回执。', null, null)
      setNotice(`原生实例 ${value.id} 已登记。`)
      await refreshList()
      setSelectedId(value.id)
      formElement.reset()
    } catch (failure) {
      if (isExpired(failure)) return
      const uncertain = failure instanceof ApiError && (failure.status === 0 || failure.status >= 500 || failure.code === 'RESULT_UNKNOWN')
      setActionError(`${errorText(failure)}${uncertain ? ' 登记结果可能尚未确认；请先刷新原生实例列表，再决定是否重新登记。系统没有自动重试。' : ''}`)
    } finally { setBusy(false) }
  }

  function submitCommand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const command = String(new FormData(event.currentTarget).get('command'))
    if (!command || command.trim() !== command || /[\u0000-\u001f\u007f]/.test(command) || command.startsWith('/') || command.split(/\s+/)[0]?.toLowerCase() === 'stop') {
      setActionError('请输入一条不含控制字符、首尾空格或前置 / 的游戏命令；停服请使用“停止”。')
      return
    }
    commandHistory.current=[...commandHistory.current.filter(value=>value!==command),command].slice(-100);commandIndex.current=-1;void act('command', { command })
  }

  const unavailable = health === null
  return <>
    <div className="page-intro"><div><p className="eyebrow">原生 Java 运行服务</p><h2>原生实例</h2><p className="muted">管理独立原生运行时登记的实例。原生实例 ID 使用名称空间规则（小写字母、数字和短横线），与旧 MCSManager 数字实例 ID 分开。</p></div><button className="secondary-button" onClick={() => void refreshList()} disabled={loading || busy}>刷新列表</button></div>
    <p className="remote-warning">备份与恢复需要实例停止。恢复会覆盖实例文件；请先核对备份。每个写操作都需单独确认，失败后不会自动重试。</p>
    {notice && <p className="notice-banner" role="status">{notice}</p>}
    {error && <p className="remote-warning" role="alert">{error}</p>}
    {actionError && <p className="remote-warning" role="alert">{actionError}</p>}
    {health && <p className="runtime-health" role="status">原生运行时：{health.status} · API {health.api_version}{health.platform ? ` · ${health.platform}` : ''}</p>}
    {unavailable && !error && <p role="status">正在检查原生运行时…</p>}
    {user.role === 'admin' && health?.capabilities.includes('install') && <NativeInstallWizard
      onExpired={onExpired} instances={instances ?? []} onOpen={async id => {
        setActionError(''); setNotice(`实例 ${id} 已登记。`)
        await refreshList()
        setSelectedId(id)
        document.querySelector('.runtime-layout')?.scrollIntoView?.({ block: 'start' })
      }} />}
    {instances && <div className="runtime-layout">
      <section className="detail-section runtime-list"><div className="runtime-section-heading"><h3>原生实例列表</h3><span>{instances.length} 个实例</span></div>
        {!instances.length ? <p className="muted">暂无已登记的原生实例。</p> : <ul className="runtime-instance-list">{instances.map(instance => <li key={instance.id}><button className={`runtime-instance-choice${selectedId === instance.id ? ' selected' : ''}`} disabled={busy} onClick={() => { setNotice(''); setActionError(''); setSelectedId(instance.id); navigate(`/native-runtime?instance=${encodeURIComponent(instance.id)}`, { replace: true }) }}><strong>{instance.name}</strong><span className={`status-pill ${instance.state === 'running' ? 'running' : ''}`}>{stateLabels[instance.state] || instance.state}</span><code>{instance.id}</code></button></li>)}</ul>}
      </section>
      {selectedId && <section className="runtime-detail">
        <section className="detail-section"><div className="runtime-section-heading"><h3>实例状态</h3><button className="secondary-button" disabled={loading || busy} onClick={() => void refreshDetails()}>刷新详情</button></div>
          {detail ? <><dl className="runtime-facts"><div><dt>名称</dt><dd>{detail.name}</dd></div><div><dt>原生实例 ID</dt><dd><code>{detail.id}</code></dd></div><div><dt>状态</dt><dd>{stateLabels[detail.state] || detail.state}</dd></div><div><dt>Minecraft</dt><dd>{detail.version ?? '未指定'}</dd></div><div><dt>Java</dt><dd>{detail.java_major ?? '默认环境'}</dd></div><div><dt>服务器 JAR</dt><dd>{detail.jar}</dd></div><div><dt>内存</dt><dd>{detail.memory_mb} MiB</dd></div><div><dt>进程 ID</dt><dd>{detail.pid ?? '无'}</dd></div><div><dt>启动就绪</dt><dd>{detail.ready ? '是' : '否'}</dd></div><div><dt>退出码</dt><dd>{detail.exit_code ?? '无'}</dd></div><div><dt>需要恢复</dt><dd>{detail.recovery_required ? '是' : '否'}</dd></div><div><dt>CPU</dt><dd>{metrics.cpu===null?'采集中':`${metrics.cpu.toFixed(1)}%`}</dd></div><div><dt>内存驻留</dt><dd>{metrics.rss===null?'—':`${(metrics.rss/1024/1024).toFixed(0)} MiB`}</dd></div></dl></> : <p role="status">实例状态尚未读取成功，请刷新详情。</p>}
          {user.role === 'admin' && <div className="action-bar"><button className="primary-button" disabled={busy || loading || !detail} onClick={() => void act('start')}>启动</button><button className="secondary-button" disabled={busy || loading || !detail || detail.state !== 'running'} onClick={() => void act('restart')}>重启</button><button className="secondary-button danger-button" disabled={busy || loading || !detail} onClick={() => void act('stop')}>停止</button><button className="secondary-button" disabled={busy || loading || !detail} onClick={() => void act('backups')}>创建备份</button></div>}
        </section>
        <section className="detail-section"><div className="runtime-section-heading"><h3>在线玩家</h3><button className="secondary-button" disabled={loading || busy || detail?.state !== 'running'} onClick={() => void refreshDetails()}>刷新玩家</button></div>{players ? <><p>{players.online_count} / {players.max_players} 人在线 · {players.refreshed ? '刚刚更新' : '缓存数据'}</p>{players.players.length ? <p>{players.players.join('\u3001')}</p> : <p className="muted">当前没有在线玩家。</p>}</> : <p className="muted">{detail?.ready ? '点击刷新读取在线玩家。' : '实例启动并就绪后可查看在线玩家。'}</p>}</section>
        {user.role === 'admin' && <section className="detail-section"><h3>玩家管理</h3><p className="field-help">踢出、封禁、解封和 OP 操作通过 Minecraft 控制台执行，服务器回执显示在下方实时控制台。</p>{players?.players.length ? <ul className="player-list">{players.players.map(player => <li key={player}><strong>{player}</strong><div className="action-bar"><button className="secondary-button danger-button" disabled={busy || loading || detail?.state !== 'running'} onClick={() => void act('command', {command:`kick ${player}`})}>踢出</button><button className="secondary-button danger-button" disabled={busy || loading || detail?.state !== 'running'} onClick={() => void act('command', {command:`ban ${player}`})}>封禁</button><button className="secondary-button" disabled={busy || loading || detail?.state !== 'running'} onClick={() => void act('command', {command:`op ${player}`})}>设为 OP</button></div></li>)}</ul> : <p className="muted">服务器运行时会在此显示在线玩家。</p>}<form className="management-form" onSubmit={event=>{event.preventDefault();const form=new FormData(event.currentTarget);const player=String(form.get('player')).trim();const action=String(form.get('action'));if(/^[A-Za-z0-9_]{3,16}$/.test(player)){void act('command',{command:`${action} ${player}`});event.currentTarget.reset()}}}><label>玩家名称<input name="player" required pattern="[A-Za-z0-9_]{3,16}" minLength={3} maxLength={16} disabled={busy || loading || detail?.state !== 'running'} /></label><label>账号操作<select name="action" disabled={busy || loading || detail?.state !== 'running'}><option value="kick">踢出</option><option value="ban">封禁</option><option value="pardon">解除封禁</option><option value="op">授予 OP</option><option value="deop">移除 OP</option></select></label><button className="secondary-button" disabled={busy || loading || detail?.state !== 'running'}>执行</button></form></section>}
        <section className="detail-section"><div className="runtime-section-heading"><h3>Whitelist</h3><button className="secondary-button" disabled={loading || busy} onClick={() => void getNativeWhitelist(selectedId).then(setWhitelist).catch(failure => { if (!isExpired(failure)) setActionError(errorText(failure)) })}>Refresh state</button></div>
          {whitelist ? <><p>{whitelist.enabled === null ? 'white-list is not set in server.properties' : whitelist.enabled ? 'Configured enabled in server.properties' : 'Configured disabled in server.properties'} | {whitelist.entries.length} players | source {whitelist.source}</p>{whitelist.entries.length ? <ul className="player-list">{whitelist.entries.map(entry => <li key={entry.uuid}><strong>{entry.name}</strong><code>{entry.uuid}</code>{user.role === 'admin' && <button className="secondary-button danger-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('remove',entry.name)}>Remove</button>}</li>)}</ul> : <p className="muted">List is empty.</p>}</> : <p className="muted">Whitelist file state unavailable.</p>}
          {user.role === 'admin' && <><div className="action-bar"><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('on')}>Enable</button><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('off')}>Disable</button><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('reload')}>Reload</button></div><form className="management-form" onSubmit={event=>{event.preventDefault();const form=event.currentTarget;const player=String(new FormData(form).get('player')).trim();void manageWhitelist('add',player);form.reset()}}><label>Player<input name="player" required pattern="[A-Za-z0-9_]{3,16}" minLength={3} maxLength={16} disabled={busy || detail?.state !== 'running'} /></label><button className="secondary-button" disabled={busy || detail?.state !== 'running'}>Add player</button></form></>}
        </section>
        <section className="detail-section"><h3>World rules</h3><p className="field-help">Query or update one gamerule. Values are shown as confirmed only after matching the server log response.</p><form className="management-form" onSubmit={event=>{event.preventDefault();const form=new FormData(event.currentTarget);const rule=String(form.get('rule')).trim();const value=String(form.get('value')).trim();if(/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(rule))void queryRule(rule,value||undefined)}}><label>Rule name<input name="rule" required maxLength={64} placeholder="doDaylightCycle" disabled={busy || detail?.state !== 'running'} /></label><label>Set value (blank to query)<input name="value" maxLength={32} placeholder="true / false / number" disabled={busy || detail?.state !== 'running'} /></label><button className="secondary-button" disabled={busy || detail?.state !== 'running'}>Query / update</button></form>{ruleState && <p role="status"><code>{ruleState.name}</code> = <strong>{ruleState.value}</strong> | server confirmed</p>}</section>
        <NativeCatalog key={`catalog-${selectedId}`} id={selectedId} version={detail?.version} running={detail?.state === 'running' && detail.ready} busy={busy || loading} canManage={user.role === 'admin'} onCommand={async command => { await act('command', { command }) }} onError={setActionError} onNotice={setNotice} />
        <NativeFiles key={`files-${selectedId}`} id={selectedId} canEdit={user.role === 'admin'} />
        <section className="detail-section"><div className="runtime-section-heading"><h3>实时控制台</h3></div><NativeConsole key={selectedId} id={selectedId} initialLogs={logs} onExpired={onExpired ?? (()=>{})} onFrame={frame=>{setDetail(frame.instance);setPlayers(frame.players);setMetrics({cpu:frame.cpu_percent,rss:frame.rss_bytes})}} /></section>
        {user.role === 'admin' && <form className="detail-section management-form backup-schedule-form" onSubmit={saveBackupSchedule}><h3>Automatic backups</h3><p className="field-help">Running servers are stopped during each scheduled snapshot, then restored to their previous running state. Old backups are removed to enforce the retention limit.</p><label className="checkbox-label"><input type="checkbox" name="enabled" defaultChecked={backupSchedule?.enabled ?? false} key={`schedule-enabled-${selectedId}-${backupSchedule?.enabled}`} />Enable automatic backups</label><div className="runtime-register-fields"><label>Interval (hours)<input name="interval_hours" type="number" min="1" max="720" defaultValue={backupSchedule?.interval_hours ?? 24} key={`schedule-interval-${selectedId}-${backupSchedule?.interval_hours}`} required /></label><label>Keep backups<input name="retention" type="number" min="1" max="100" defaultValue={backupSchedule?.retention ?? 7} key={`schedule-retention-${selectedId}-${backupSchedule?.retention}`} required /></label></div>{backupSchedule?.enabled && backupSchedule.next_run && <p className="muted">Next run: {new Date(backupSchedule.next_run).toLocaleString()}</p>}{backupSchedule?.last_run && <p className="muted">Last run: {new Date(backupSchedule.last_run).toLocaleString()}{backupSchedule.last_error ? ` | Failed: ${backupSchedule.last_error}` : ''}</p>}<button className="secondary-button" disabled={busy || loading}>Save schedule</button></form>}
        <section className="detail-section"><h3>备份元数据</h3>{backups === null ? <p className="muted">刷新实例详情以读取备份列表。</p> : !backups.length ? <p className="muted">暂无备份。</p> : <div className="table-scroll"><table className="data-table"><thead><tr><th>备份 ID</th><th>创建时间</th><th>大小</th><th>SHA-256</th>{user.role === 'admin' && <th>恢复</th>}</tr></thead><tbody>{backups.map(backup => <tr key={backup.id}><td><code>{backup.id}</code></td><td>{new Date(backup.created_at).toLocaleString()}</td><td>{(backup.bytes / 1024 / 1024).toFixed(1)} MiB</td><td><code>{backup.sha256}</code></td>{user.role === 'admin' && <td><button className="secondary-button danger-button" disabled={busy || loading || !detail} onClick={() => void act('restore', { backup_id: backup.id })}>恢复</button></td>}</tr>)}</tbody></table></div>}</section>
        {user.role === 'admin' && <form className="form-panel management-form" onSubmit={submitCommand}><h3>发送单条游戏命令</h3><label>命令<input name="command" maxLength={512} required placeholder="例如：list" disabled={busy || loading || !detail} onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();const history=commandHistory.current;commandIndex.current=Math.max(-1,Math.min(history.length-1,commandIndex.current+(event.key==='ArrowUp'?1:-1)));event.currentTarget.value=commandIndex.current<0?'':history[history.length-1-commandIndex.current]??''}}} /></label><p className="field-help">每次只发送一条命令。停止实例请使用上方的“停止”操作。</p><button className="primary-button" disabled={busy || loading || !detail}>发送命令</button></form>}
      </section>}
    </div>}
    {user.role === 'admin' && !unavailable && <form className="form-panel management-form runtime-register" onSubmit={register}><h3>登记已有原生实例目录</h3><p className="field-help">先由运维准备运行主机上的 <code>&lt;MC_RUNTIME_DATA&gt;/instances/&lt;id&gt;/</code>、可信服务器 JAR 与已同意 EULA 的 eula.txt。登记仅保存配置，不会创建目录或下载服务端。</p><div className="runtime-register-fields"><label>原生实例 ID<input name="id" required pattern="[a-z0-9][a-z0-9\-]{0,47}" maxLength={48} placeholder="例如 survival-east" disabled={busy} /></label><label>显示名称<input name="name" required maxLength={100} disabled={busy} /></label><label>服务器 JAR 文件名<input name="jar" required pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,100}\.jar" maxLength={105} placeholder="server.jar" disabled={busy} /></label><label>内存（MiB）<input name="memory_mb" type="number" min={256} max={16384} step={1} defaultValue={2048} required disabled={busy} /></label></div><button className="primary-button" disabled={busy}>登记实例</button></form>}
  </>
}
