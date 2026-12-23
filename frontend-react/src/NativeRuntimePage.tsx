import { PanelIcon, PanelNote } from './PanelNote'
import { firstFreePort, portError } from './nativePorts'
import { NativeFiles } from './NativeFiles'
import { NativeGamerules } from './NativeGamerules'
import { NativeCatalog } from './NativeCatalog'
import { NativeInstallWizard } from './NativeInstallWizard'
import { NativeConsole } from './NativeConsole'
import { confirmAction } from './ConfirmDialog'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError, getNativeBackups, getNativeBackupSchedule, setNativeBackupSchedule, getNativeInstance, getNativeLogs, getNativePlayers, getNativeWhitelist, updateNativeWhitelist, getNativeRuntimeHealth, listNativeInstances, registerNativeInstance, changeNativePort, runNativeAction, type NativeWhitelist, type NativeBackup, type NativeBackupSchedule, type NativeInstance, type NativeLogPage, type NativePlayers, type NativeRuntimeHealth, type User } from './api/client'

import { nativePath, nativeStatus, nativeTab, nativeTabs, type NativeTab } from './paths'

const unavailableText = '原生运行时尚未启用。请运维人员配置并启用 NATIVE_RUNTIME_URL 与 NATIVE_RUNTIME_TOKEN；此页面不会转发到旧 MCSManager 实例。'
const errorText = (failure: unknown) => failure instanceof ApiError ? `${failure.status === 403 ? '权限不足：' : ''}${failure.message}${failure.requestId ? `（请求编号：${failure.requestId}）` : ''}` : '请求失败，请查看连接状态后再操作。'

type PageProps = { user: User; onExpired?: () => void }

export function NativeRuntimePage(props: PageProps) {
  const { id } = useParams()
  const query = new URLSearchParams(useLocation().search)
  const selected = id ?? query.get('instance')
  const tab = nativeTab(query.get('tab'))
  if (!selected) return <InstanceList {...props} create={query.has('create')} />
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(selected)) {
    return <><p role="alert">原生实例标识无效。</p><Link to="/native-runtime">返回实例列表</Link></>
  }
  if (!id) return <Navigate replace to={nativePath(selected, tab)} />
  return <InstanceDetail key={id} {...props} selectedId={id} tab={tab} />
}

function InstanceList({ user, onExpired, create }: PageProps & { create: boolean }) {
  const navigate = useNavigate()
  const [panel, setPanel] = useState<'create' | 'register' | null>()
  const [health, setHealth] = useState<NativeRuntimeHealth | null>(null)
  const [instances, setInstances] = useState<NativeInstance[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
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
    } catch (failure) {
      if (!alive.current || isExpired(failure)) return
      setHealth(null); setInstances(null)
      setError(failure instanceof ApiError && failure.status === 404 ? unavailableText
        : failure instanceof ApiError && failure.status === 403 ? errorText(failure)
          : `原生运行服务当前不可用。${errorText(failure)}`)
    } finally { setLoading(false) }
  }

  useEffect(() => { alive.current = true; void refreshList(); return () => { alive.current = false } }, [])
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!instances || loading || busy || user.role !== 'admin') return
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const value = { id: String(form.get('id')).trim(), name: String(form.get('name')).trim(), jar: String(form.get('jar')).trim(), memory_mb: Number(form.get('memory_mb')), port: Number(form.get('port')) }
    const invalidPort = portError(value.port, instances)
    if (invalidPort) { setActionError(invalidPort); return }
    if (!await confirmAction(`确认登记已有目录中的原生实例“${value.name}”（ID ${value.id}，游戏端口 ${value.port}）？这会登记其服务器 JAR、内存和端口配置，不会创建目录。`)) return
    setBusy(true); setActionError(''); setNotice('')
    try {
      const receipt = await registerNativeInstance({ ...value, confirm: true })
      if (!receipt.success) throw new ApiError(502, 'RESULT_UNKNOWN', '未取得可靠登记回执。', null, null)
      setNotice(`原生实例 ${value.id} 已登记。`)
      if (alive.current) navigate(nativePath(value.id))
      formElement.reset()
    } catch (failure) {
      if (isExpired(failure)) return
      const uncertain = failure instanceof ApiError && (failure.status === 0 || failure.status >= 500 || failure.code === 'RESULT_UNKNOWN')
      setActionError(`${errorText(failure)}${uncertain ? ' 登记结果可能尚未确认；请先刷新原生实例列表，再决定是否重新登记。系统没有自动重试。' : ''}`)
    } finally { setBusy(false) }
  }

  const admin = user.role === 'admin'
  const install = health?.capabilities.includes('install')
  // Only choose a default until the user explicitly opens or closes a panel.
  const defaultPanel = install ? 'create' : 'register'
  const activePanel = panel === undefined ? (create || !instances?.length ? defaultPanel : null) : panel
  function togglePanel(target: 'create' | 'register') {
    setPanel(activePanel === target ? null : target)
    if (create) navigate('/native-runtime', { replace: true })
  }
  return <>
    <div className="page-intro">
      <div><p className="eyebrow">原生运行时</p><h2>原生实例</h2><p className="muted">{instances ? `共 ${instances.length} 个实例 · ${instances.filter(row => row.state === 'running').length} 个运行中` : '管理本机的 Java 服务器'}</p></div>
      <div className="instance-actions">
        <button className="secondary-button" onClick={() => void refreshList()} disabled={loading || busy}><PanelIcon name="refresh" />刷新列表</button>
        {admin && health && instances && <>
          <button className={install ? 'secondary-button' : 'primary-button'} disabled={busy}
            aria-controls="register-instance" aria-expanded={activePanel === 'register'} onClick={() => togglePanel('register')}>
            <PanelIcon name="folder" />登记已有目录
          </button>
          {install && <button className="primary-button" disabled={busy}
            aria-controls="create-instance" aria-expanded={activePanel === 'create'} onClick={() => togglePanel('create')}>
            <PanelIcon name="plus" />创建原生实例
          </button>}
        </>}
      </div>
    </div>
    {notice && <p className="notice-banner" role="status">{notice}</p>}
    {error && <p className="remote-warning" role="alert">{error}</p>}
    {actionError && <p className="remote-warning" role="alert">{actionError}</p>}
    {!health && !error && <p role="status">正在检查原生运行时…</p>}
    {admin && install && instances && <div id="create-instance" hidden={activePanel !== 'create'}>
      <NativeInstallWizard onExpired={onExpired} instances={instances} onOpen={id => navigate(nativePath(id))} />
    </div>}
    {admin && health && instances && <div id="register-instance" hidden={activePanel !== 'register'}>
      <form className="form-panel runtime-register" onSubmit={register}>
        <h3>登记已有原生实例目录</h3>
        <PanelNote>登记只保存配置，不会创建目录或下载服务端。请先在运行主机的 <code>&lt;MC_RUNTIME_DATA&gt;/instances/&lt;id&gt;/</code> 中准备可信的服务器 JAR 和已同意 EULA 的 <code>eula.txt</code>。</PanelNote>
        <div className="runtime-register-fields">
          <label>原生实例 ID<input name="id" required pattern="[a-z0-9][a-z0-9\-]{0,47}" maxLength={48} placeholder="例如 survival-east" disabled={busy} /></label>
          <label>显示名称<input name="name" required maxLength={100} disabled={busy} /></label>
          <label>服务器 JAR 文件名<input name="jar" required pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{0,100}\.jar" maxLength={105} placeholder="server.jar" disabled={busy} /></label>
          <label>内存（MiB）<input name="memory_mb" type="number" min={256} max={16384} step={1} defaultValue={2048} required disabled={busy} /></label>
          <label>游戏端口<input name="port" type="number" min={25565} max={25664} step={1} defaultValue={firstFreePort(instances)} required disabled={busy} /><small>可用范围 <code>25565–25664</code>，每个实例使用独立端口。</small></label>
        </div>
        <button className="primary-button" disabled={busy}>登记实例</button>
      </form>
    </div>}
    {instances && <section aria-label="原生实例列表">
      {!instances.length ? <p className="empty-state">暂无已登记的原生实例。</p> :
        <ul className="instance-grid">{instances.map(instance => <li key={instance.id}>
          <Link className="instance-card" to={nativePath(instance.id)}>
            <span className={`server-cube${instance.state === 'running' ? ' online' : ''}`} aria-hidden="true"><i /></span>
            <span className="instance-identity"><strong>{instance.name}</strong><code className="meta-badge">{instance.id}</code></span>
            <span className={`instance-state${instance.state === 'running' ? ' is-running' : ''}`}><i />{nativeStatus(instance.state)}</span>
            <span className="instance-meta">
              <span>{instance.version || '未指定版本'}</span><span>{instance.memory_mb} MiB</span><span>端口 {instance.port}</span>
            </span>
            <span className="instance-open">进入管理 →</span>
          </Link>
        </li>)}</ul>}
    </section>}
  </>
}

function InstanceDetail({ user, onExpired, selectedId, tab }: PageProps & { selectedId: string; tab: NativeTab }) {
  const [detail, setDetail] = useState<NativeInstance | null>(null)
  const [logs, setLogs] = useState<NativeLogPage | null>(null)
  const [players, setPlayers] = useState<NativePlayers | null>(null)
  const [whitelist, setWhitelist] = useState<NativeWhitelist | null>(null)
  const [metrics,setMetrics]=useState<{cpu:number|null;rss:number|null}>({cpu:null,rss:null})
  const [backups, setBackups] = useState<NativeBackup[] | null>(null)
  const [backupSchedule, setBackupSchedule] = useState<NativeBackupSchedule | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const detailGeneration = useRef(0)
  const commandHistory=useRef<string[]>([])
  const commandIndex=useRef(-1)
  const alive = useRef(true)
  const isExpired = (failure: unknown) => {
    if (failure instanceof ApiError && failure.status === 401) { onExpired?.(); return true }
    return false
  }

  async function refreshDetails(id = selectedId) {
    if (!id) return
    const ticket = ++detailGeneration.current
    setLoading(true)
    const current = getNativeInstance(id)
    let rechecked: NativeInstance | undefined
    const online = current.then(async instance => {
      if (instance.state !== 'running' || !instance.ready || ticket !== detailGeneration.current) return null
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
    if (!alive.current || ticket !== detailGeneration.current) return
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

  useEffect(() => {
    alive.current = true
    void refreshDetails()
    return () => { alive.current = false; detailGeneration.current++ }
  }, [selectedId])

  async function refreshPlayers() {
    const ticket = detailGeneration.current
    try {
      const current = await getNativePlayers(selectedId)
      if (alive.current && ticket === detailGeneration.current) setPlayers(current)
    } catch (failure) {
      if (!alive.current || ticket !== detailGeneration.current) return
      setPlayers(null)
      if (!isExpired(failure)) setActionError(errorText(failure))
    }
  }

  async function act(action: 'start' | 'stop' | 'restart' | 'command' | 'backups' | 'restore', extra: { command?: string; backup_id?: string } = {}) {
    if (!selectedId || busy || loading || !detail || user.role !== 'admin') return false
    const instanceName = detail?.name || selectedId
    const description = action === 'start' ? '启动' : action === 'stop' ? '停止' : action === 'restart' ? '重启' : action === 'command' ? '发送单条命令' : action === 'backups' ? '创建备份' : action === 'restore' ? `恢复备份 ${extra.backup_id}` : '执行操作'
    if (!await confirmAction(`确认在原生实例“${instanceName}”（ID ${selectedId}）执行：${description}？${action === 'restore' ? '恢复将覆盖实例目录中的全部文件，必须先停服。' : action === 'backups' ? '创建整个实例目录的停服快照，必须先停服。' : '此操作将发送给原生运行时。'}`, action === 'command' ? extra.command : undefined)) return false
    setBusy(true); setActionError(''); setNotice('')
    try {
      const receipt = await runNativeAction(selectedId, action, extra)
      if (!receipt.success) throw new ApiError(502, 'RESULT_UNKNOWN', '未取得可靠操作回执。', null, null)
      setNotice(`${description}请求已提交。${action === 'command' ? '仅确认命令已发送，请查看游戏日志核对执行结果。' : ''}`)
      await refreshDetails(selectedId)
      return true
    } catch (failure) {
      if (isExpired(failure)) return false
      const uncertain = failure instanceof ApiError && (failure.status === 0 || failure.status >= 500 || failure.code === 'RESULT_UNKNOWN')
      setActionError(`${errorText(failure)}${uncertain ? ' 写操作结果可能尚未确认；请先手动刷新实例状态，再决定是否发起新操作。系统没有自动重试。' : ''}`)
      return false
    } finally { setBusy(false) }
  }

  async function savePort(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || loading || user.role !== 'admin' || detail?.state !== 'stopped') return
    const port = Number(new FormData(event.currentTarget).get('port'))
    setActionError(''); setNotice('')
    const invalidPort = portError(port)
    if (invalidPort) { setActionError(invalidPort); return }
    if (!await confirmAction(`确认将“${detail.name}”的游戏端口从 ${detail.port} 改为 ${port}？下次启动时生效。`)) return
    setBusy(true)
    try {
      const receipt = await changeNativePort(selectedId, port)
      if (!receipt?.success || receipt.data?.id !== selectedId || receipt.data.port !== port) {
        throw new ApiError(502, 'RESULT_UNKNOWN', '无法确认端口修改结果，请刷新详情核对。', null, null)
      }
      setDetail(receipt.data)
      setNotice(`游戏端口已更新为 ${port}，下次启动时生效。`)
    } catch (failure) {
      if (!isExpired(failure)) setActionError(errorText(failure))
    } finally { setBusy(false) }
  }

  async function saveBackupSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedId || busy || user.role !== 'admin') return
    const form = new FormData(event.currentTarget)
    setBusy(true); setActionError(''); setNotice('')
    try {
      const result = await setNativeBackupSchedule(selectedId, { enabled: form.get('enabled') === 'on', interval_hours: Number(form.get('interval_hours')), retention: Number(form.get('retention')) })
      setBackupSchedule(result); setNotice('自动备份计划已保存。备份期间会暂停运行中的实例，完成后自动启动。')
    } catch (failure) { if (!isExpired(failure)) setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }

  async function manageWhitelist(action: 'on'|'off'|'reload'|'add'|'remove', player?: string) {
    if (!selectedId || busy || user.role !== 'admin') return
    setBusy(true); setActionError(''); setNotice('')
    try { const result = await updateNativeWhitelist(selectedId, action, player); if (!result.success) throw new ApiError(502, 'RESULT_UNKNOWN', '白名单操作尚未确认', null, null); setNotice('操作已提交，以下显示白名单文件中的最新记录。'); setWhitelist(await getNativeWhitelist(selectedId)) }
    catch (failure) { if (!isExpired(failure)) setActionError(errorText(failure)) }
    finally { setBusy(false) }
  }
  function submitCommand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const command = String(new FormData(event.currentTarget).get('command'))
    if (!command || command.trim() !== command || /[\u0000-\u001f]/.test(command) || command.startsWith('/') || command.split(/\s+/)[0]?.toLowerCase() === 'stop') {
      setActionError('请输入一条不含控制字符、首尾空格或前置 / 的游戏命令；停服请使用“停止”。')
      return
    }
    commandHistory.current=[...commandHistory.current.filter(value=>value!==command),command].slice(-100);commandIndex.current=-1;void act('command', { command })
  }

  const playerLocked = busy || loading || detail?.state !== 'running' || !detail.ready
  async function submitPlayerAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const player = String(data.get('player')).trim()
    if (playerLocked || !/^[A-Za-z0-9_]{3,16}$/.test(player)) return
    if (await act('command', { command: `${data.get('action')} ${player}` })) form.reset()
  }

  const backupButton = user.role === 'admin' && <button className="secondary-button" disabled={busy || loading || !detail} onClick={() => void act('backups')}>创建备份</button>
  return <section className="runtime-detail">
    <Link className="instance-back secondary-button button-link" to="/native-runtime">← 返回实例列表</Link>
    <div className="instance-heading">
      <span className={`server-cube${detail?.state === 'running' ? ' online' : ''}`} aria-hidden="true"><i /></span>
      <div><h2>{detail?.name || selectedId}</h2><code className="meta-badge">{selectedId}</code></div>
      {detail && <span className={`instance-state${detail.state === 'running' ? ' is-running' : ''}`}><i />{nativeStatus(detail.state)}</span>}
      <button className="secondary-button" disabled={loading || busy} onClick={() => void refreshDetails()}>刷新详情</button>
    </div>
    <nav className="instance-tabs" aria-label="实例功能">
      {(Object.keys(nativeTabs) as NativeTab[]).map(key => <Link key={key} to={nativePath(selectedId, key)} aria-current={key === tab ? 'page' : undefined}>{nativeTabs[key]}</Link>)}
    </nav>
    {notice && <p className="notice-banner" role="status">{notice}</p>}
    {error && <p className="remote-warning" role="alert">{error}</p>}
    {actionError && <p className="remote-warning" role="alert">{actionError}</p>}
    {!detail && loading && <p role="status">正在读取实例…</p>}
    {/* Keep the editor mounted even when a detail refresh fails. File reads have their own access checks. */}
    {tab === 'files' && <NativeFiles id={selectedId} canEdit={user.role === 'admin'} />}
    {detail && <>
      {tab === 'overview' && <section className="detail-section"><h3>实例状态</h3>
        <dl className="runtime-facts">
          <div><dt>名称</dt><dd>{detail.name}</dd></div>
          <div><dt>原生实例 ID</dt><dd><code className="meta-badge">{detail.id}</code></dd></div>
          <div><dt>状态</dt><dd>{nativeStatus(detail.state)}</dd></div>
          <div><dt>Minecraft</dt><dd className="fact-value">{detail.version ?? '未指定'}</dd></div>
          <div><dt>Java</dt><dd className="fact-value">{detail.java_major ?? '默认环境'}</dd></div>
          <div><dt>服务器 JAR</dt><dd className="fact-value">{detail.jar}</dd></div>
          <div><dt>内存</dt><dd className="fact-value">{detail.memory_mb} MiB</dd></div>
          <div><dt>游戏端口</dt><dd className="fact-value">{detail.port}</dd></div>
          <div><dt>进程 ID</dt><dd className="fact-value">{detail.pid ?? '无'}</dd></div>
          <div><dt>启动就绪</dt><dd>{detail.ready ? '是' : '否'}</dd></div>
          <div><dt>退出码</dt><dd className="fact-value">{detail.exit_code ?? '无'}</dd></div>
          <div><dt>需要恢复</dt><dd>{detail.recovery_required ? '是' : '否'}</dd></div>
          <div><dt>CPU</dt><dd className="fact-value">{metrics.cpu===null?'采集中':`${metrics.cpu.toFixed(1)}%`}</dd></div>
          <div><dt>内存驻留</dt><dd className="fact-value">{metrics.rss===null?'—':`${(metrics.rss/1024/1024).toFixed(0)} MiB`}</dd></div>
        </dl>
        {user.role === 'admin' && <div className="action-bar">
          <button className="primary-button" disabled={busy || loading} onClick={() => void act('start')}>启动</button>
          <button className="secondary-button" disabled={busy || loading || detail.state !== 'running'} onClick={() => void act('restart')}>重启</button>
          <button className="secondary-button danger-button" disabled={busy || loading} onClick={() => void act('stop')}>停止</button>
          {backupButton}
        </div>}
      </section>}
      {tab === 'overview' && user.role === 'admin' && <form className="form-panel port-settings" onSubmit={savePort}>
        <div className="port-description">
          <h3><label htmlFor="game-port">游戏端口</label></h3>
          {detail.state !== 'stopped' && <span className="port-lock"><PanelIcon name="lock" />停服后可修改</span>}
          <p className="field-help" id="port-hint"><span>可用范围 <code className="meta-badge">25565–25664</code></span><span>下次启动时生效</span></p>
        </div>
        <div className="port-controls">
          <input id="game-port" aria-describedby="port-hint" name="port" type="number" min={25565} max={25664} step={1}
            defaultValue={detail.port} key={`${selectedId}-${detail.port}`} required disabled={loading || busy || detail.state !== 'stopped'} />
          <button className="secondary-button" disabled={loading || busy || detail.state !== 'stopped'}>保存端口</button>
        </div>
      </form>}
      {(tab === 'overview' || tab === 'players') && <section className="detail-section">
        <div className="runtime-section-heading">
          <div className="player-summary">
            <h3>在线玩家</h3>
            {players && <><code className="meta-badge">{players.online_count} / {players.max_players}</code>
              <span className="muted">{players.refreshed ? '刚刚更新' : '缓存数据'}</span></>}
          </div>
          <button className="secondary-button" disabled={loading || busy || detail.state !== 'running'} onClick={() => void refreshDetails()}>刷新玩家</button>
        </div>
        {!players ? <p className="muted">{detail.ready ? '点击刷新读取在线玩家。' : '实例启动并就绪后可查看在线玩家。'}</p> :
          players.players.length > 0 && <ul className="player-list">{players.players.map(player => <li key={player}>
            <strong>{player}</strong>
            {tab === 'players' && user.role === 'admin' && <div className="action-bar">
              <button className="secondary-button danger-button" disabled={playerLocked} onClick={() => void act('command', { command: `kick ${player}` })}>踢出</button>
              <button className="secondary-button danger-button" disabled={playerLocked} onClick={() => void act('command', { command: `ban ${player}` })}>封禁</button>
              <button className="secondary-button" disabled={playerLocked} onClick={() => void act('command', { command: `op ${player}` })}>设为管理员</button>
            </div>}
          </li>)}</ul>}
      </section>}
      {tab === 'players' && user.role === 'admin' && <section className="detail-section">
        <div className="runtime-section-heading">
          <h3>玩家管理</h3>
          <Link className="secondary-button button-link" to={nativePath(selectedId, 'console')}>查看终端回执</Link>
        </div>
        {playerLocked && !busy && !loading && <PanelNote>实例启动并就绪后才能执行玩家操作。</PanelNote>}
        <form className="management-form" onSubmit={submitPlayerAction}>
          <label>玩家名称<input name="player" placeholder="输入玩家名称" required pattern="[A-Za-z0-9_]{3,16}" minLength={3} maxLength={16} disabled={playerLocked} /></label>
          <label>账号操作<select name="action" disabled={playerLocked}>
            <option value="kick">踢出</option><option value="ban">封禁</option><option value="pardon">解除封禁</option>
            <option value="op">授予管理员权限</option><option value="deop">移除管理员权限</option>
          </select></label>
          <button className="primary-button" disabled={playerLocked}>执行</button>
        </form>
      </section>}
      {tab === 'whitelist' && <>
        <section className="detail-section"><div className="runtime-section-heading"><h3>白名单</h3><button className="secondary-button" disabled={loading || busy} onClick={() => void getNativeWhitelist(selectedId).then(setWhitelist).catch(failure => { if (!isExpired(failure)) setActionError(errorText(failure)) })}>刷新状态</button></div>
          {whitelist ? <><p className="muted">{whitelist.enabled === null ? '未配置白名单' : whitelist.enabled ? '已启用白名单' : '已关闭白名单'} · {whitelist.entries.length} 位玩家 · 来源：{whitelist.source}</p>{whitelist.entries.length ? <ul className="player-list">{whitelist.entries.map(entry => <li key={entry.uuid}><strong>{entry.name}</strong><code>{entry.uuid}</code>{user.role === 'admin' && <button className="secondary-button danger-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('remove',entry.name)}>移除</button>}</li>)}</ul> : <p className="muted">白名单暂无成员。</p>}</> : <p className="muted">暂时无法读取白名单文件。</p>}
          {user.role === 'admin' && <><div className="action-bar"><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('on')}>启用</button><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('off')}>关闭</button><button className="secondary-button" disabled={busy || detail?.state !== 'running'} onClick={() => void manageWhitelist('reload')}>重新加载</button></div><form className="management-form" onSubmit={event=>{event.preventDefault();const form=event.currentTarget;const player=String(new FormData(form).get('player')).trim();void manageWhitelist('add',player);form.reset()}}><label>玩家名称<input name="player" required pattern="[A-Za-z0-9_]{3,16}" minLength={3} maxLength={16} disabled={busy || detail?.state !== 'running'} /></label><button className="secondary-button" disabled={busy || detail?.state !== 'running'}>添加玩家</button></form></>}
        </section>
      </>}
      {tab === 'gamerules' && <NativeGamerules key={`${selectedId}-${detail.version}-${detail.ready}`} id={selectedId} version={detail.version}
        running={detail.state === 'running' && detail.ready} busy={busy || loading} canManage={user.role === 'admin'} />}
      {tab === 'tools' && <NativeCatalog key={`catalog-${selectedId}-${detail.version}`} id={selectedId} version={detail.version}
        running={detail.state === 'running' && detail.ready} busy={busy || loading} canManage={user.role === 'admin'}
        players={players?.players ?? []} onRefreshPlayers={refreshPlayers} onCommand={command => act('command', { command })}
        onError={setActionError} onNotice={setNotice} />}
      {tab === 'console' && <>
        <section className="detail-section"><div className="runtime-section-heading"><h3>实时控制台</h3></div><NativeConsole key={selectedId} id={selectedId} initialLogs={logs} onExpired={onExpired ?? (()=>{})} onFrame={frame=>{setDetail(frame.instance);setPlayers(frame.players);setMetrics({cpu:frame.cpu_percent,rss:frame.rss_bytes})}} /></section>
        {user.role === 'admin' && <form className="form-panel management-form" onSubmit={submitCommand}><h3>发送单条游戏命令</h3><label>命令<input name="command" maxLength={512} required placeholder="例如：list" disabled={busy || loading || !detail} onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();const history=commandHistory.current;commandIndex.current=Math.max(-1,Math.min(history.length-1,commandIndex.current+(event.key==='ArrowUp'?1:-1)));event.currentTarget.value=commandIndex.current<0?'':history[history.length-1-commandIndex.current]??''}}} /></label><p className="field-help">每次只发送一条命令。停止实例请使用概览页的“停止”操作。</p><button className="primary-button" disabled={busy || loading || !detail}>发送命令</button></form>}
      </>}
      {tab === 'backups' && <>
        <div className="runtime-section-heading"><PanelNote warning>手动备份和恢复前请先停服。恢复将覆盖实例目录中的全部文件。</PanelNote>{backupButton}</div>

        {user.role === 'admin' && <form className="form-panel management-form backup-schedule-form" onSubmit={saveBackupSchedule}><h3>自动备份</h3><PanelNote>自动备份会停止运行中的实例，完成后再启动。超过保留数量时，会删除最早的备份。</PanelNote><label className="checkbox-label"><input type="checkbox" name="enabled" defaultChecked={backupSchedule?.enabled ?? false} key={`schedule-enabled-${selectedId}-${backupSchedule?.enabled}`} />启用自动备份</label><div className="runtime-register-fields"><label>间隔（小时）<input name="interval_hours" type="number" min="1" max="720" defaultValue={backupSchedule?.interval_hours ?? 24} key={`schedule-interval-${selectedId}-${backupSchedule?.interval_hours}`} required /></label><label>保留份数<input name="retention" type="number" min="1" max="100" defaultValue={backupSchedule?.retention ?? 7} key={`schedule-retention-${selectedId}-${backupSchedule?.retention}`} required /></label></div>{backupSchedule?.enabled && backupSchedule.next_run && <p className="muted">下次执行：{new Date(backupSchedule.next_run).toLocaleString()}</p>}{backupSchedule?.last_run && <p className="muted">上次执行：{new Date(backupSchedule.last_run).toLocaleString()}{backupSchedule.last_error ? ` · 失败原因：${backupSchedule.last_error}` : ''}</p>}<button className="secondary-button" disabled={busy || loading}>保存计划</button></form>}
        <section className="detail-section"><h3>备份记录</h3>{backups === null ? <p className="muted">刷新实例详情以读取备份列表。</p> : !backups.length ? <p className="muted">暂无备份。</p> : <div className="table-scroll"><table className="data-table"><thead><tr><th>备份 ID</th><th>创建时间</th><th>大小</th><th>SHA-256</th>{user.role === 'admin' && <th>恢复</th>}</tr></thead><tbody>{backups.map(backup => <tr key={backup.id}><td><code>{backup.id}</code></td><td>{new Date(backup.created_at).toLocaleString()}</td><td>{(backup.bytes / 1024 / 1024).toFixed(1)} MiB</td><td><code>{backup.sha256}</code></td>{user.role === 'admin' && <td><button className="secondary-button danger-button" disabled={busy || loading || !detail} onClick={() => void act('restore', { backup_id: backup.id })}>恢复</button></td>}</tr>)}</tbody></table></div>}</section>
      </>}
    </>}
  </section>
}
