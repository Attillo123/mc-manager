import { QuickJump } from './QuickJump'
import { PanelIcon, PanelNote } from './PanelNote'
import { ServerPicker } from './ServerPicker'
import { confirmAction } from './ConfirmDialog'
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError, listNativeInstances, createBackup, getBackup, getBackupCapability, getBackups, getServer, listServers, login, logout, me, type BackupCapability, type BackupJob, type Detail, type Server, type User } from './api/client'
import { ItemGeneratorPage } from './ItemGeneratorPage'
import { DashboardPage } from './DashboardPage'
import { NativeRuntimePage } from './NativeRuntimePage'
import { CatalogPage, GamerulesPage, NodesPage, PlayersPage, ServerDetailPage, ToolsPage, WhitelistPage } from './ManagementPages'
import { bytes, nativePath, nativeTab, nativeStatus, players, safeRedirect, statusText, vuePath } from './paths'

function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  const failure = error instanceof ApiError ? error : null
  return <div className="error-state" role="alert"><p className="form-error">{failure?.status === 403 ? '权限不足：' : ''}{failure?.message || '请求失败，请稍后重试。'}{failure?.requestId && `（请求编号：${failure.requestId}）`}</p>{retry && <button className="secondary-button" onClick={retry}>重试</button>}</div>
}
function Brand() { return <><span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /><i /></span><span className="brand-name">MC Manager<small>JAVA EDITION</small></span></> }

export function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const [user, setUser] = useState<User | null>(null)
  const [checking, setChecking] = useState(true)
  const [checkedPath, setCheckedPath] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const expire = useCallback(() => {
    setUser(null)
    navigate(`/login?redirect=${encodeURIComponent(safeRedirect(`/react${location.pathname}${location.search}`))}`, { replace: true })
  }, [navigate, location.pathname, location.search])
  useEffect(() => {
    const controller = new AbortController()
    setChecking(true); setError(null)
    me(controller.signal).then(setUser).catch(failure => {
      if (controller.signal.aborted) return
      if (failure instanceof ApiError && failure.status === 401) {
        setUser(null)
        if (location.pathname !== '/login') expire()
      } else setError(failure)
    }).finally(() => { if (!controller.signal.aborted) { setCheckedPath(location.pathname); setChecking(false) } })
    return () => controller.abort()
    // Revalidate once on route entry, including after returning from Vue.
  }, [location.pathname, attempt])
  if (checking || checkedPath !== location.pathname) return <main className="session-loading" role="status">正在恢复会话…</main>
  if (error) return <main className="session-loading"><ErrorNotice error={error} retry={() => setAttempt(value => value + 1)} /></main>
  return <Routes>
    <Route path="/login" element={user ? <Navigate replace to={safeRedirect(new URLSearchParams(location.search).get('redirect')).replace('/react', '')} /> : <Login onLogin={setUser} />} />
    <Route path="/dashboard" element={user ? <Shell user={user} onLogout={expire} title="仪表盘"><DashboardPage onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/nodes" element={user ? <Shell user={user} onLogout={expire} title="节点设置"><NodesPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/servers" element={user ? <Shell user={user} onLogout={expire}><ServerList onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/servers/:id" element={user ? <Shell user={user} onLogout={expire}><ServerDetailPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/players" element={user ? <Shell user={user} onLogout={expire} title="玩家管理"><PlayersPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/tools" element={user ? <Shell user={user} onLogout={expire} title="管理工具"><ToolsPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/item-generator" element={user ? <Shell user={user} onLogout={expire} title="自定义物品生成器"><ItemGeneratorPage user={user} onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/catalog" element={user ? <Shell user={user} onLogout={expire} title="物品图鉴 / Buff"><CatalogPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/gamerules" element={user ? <Shell user={user} onLogout={expire} title="世界规则"><GamerulesPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/whitelist" element={user ? <Shell user={user} onLogout={expire} title="白名单管理"><WhitelistPage user={user} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/backups" element={user ? <Shell user={user} onLogout={expire} title="备份管理"><Backups onExpired={expire} role={user.role} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/native-runtime/:id?" element={user ? <Shell user={user} onLogout={expire} title={location.pathname === '/native-runtime' ? '原生实例' : '实例详情'}><NativeRuntimePage user={user} onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/" element={<Navigate replace to="/dashboard" />} />
    <Route path="*" element={<main className="session-loading"><h1>页面不存在</h1><Link to="/servers">返回实例列表</Link></main>} />
  </Routes>
}
function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const location = useLocation(); const navigate = useNavigate()
  const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true); setError(null)
    try {
      const result = await login({ username: String(data.get('username')), password: String(data.get('password')) })
      onLogin(result.user)
      navigate(safeRedirect(new URLSearchParams(location.search).get('redirect')).replace('/react', ''), { replace: true })
    } catch (failure) { setError(failure) } finally { setBusy(false) }
  }
  return <main className="login-page">
    <div className="login-layout">
      <aside className="login-story">
        <div className="login-brand"><Brand /></div>
        <h2>你的世界，<br />由你掌管。</h2>
      </aside>
      <section className="login-panel">
        <h1>登录管理面板</h1>
        <p className="muted">使用管理员或只读账号继续。</p>
        <form className="login-form" onSubmit={submit}>
          <label>用户名<input name="username" placeholder="请输入用户名" autoComplete="username" maxLength={64} required autoFocus /></label>
          <label>密码<input name="password" placeholder="请输入密码" type="password" autoComplete="current-password" maxLength={256} required /></label>
          {error != null && <ErrorNotice error={error} />}
          <button className="primary-button" disabled={busy}>{busy ? '登录中…' : '登录'}<span aria-hidden="true">→</span></button>
        </form>
      </section>
    </div>
  </main>
}
const groups = [
  { label: '总览', items: [['仪表盘', '/dashboard', 'dashboard'], ['服务器', '/servers', 'servers'], ['原生实例', '/native-runtime', 'cube']] },
  { label: '服务器管理', items: [['玩家', '/players', 'players'], ['管理工具', '/tools', 'tools'], ['世界规则', '/gamerules', 'rules'], ['白名单', '/whitelist', 'shield'], ['备份', '/backups', 'archive']] },
  { label: '资源与设置', items: [['物品图鉴 / Buff', '/catalog', 'book'], ['自定义物品生成器', '/item-generator', 'wand'], ['节点设置', '/nodes', 'nodes']] },
] as const
const railKey = 'mc-manager:compact-nav'
function Shell({ user, onLogout, children, title = '服务器' }: { user: User; onLogout: () => void; children: ReactNode; title?: string }) {
  const { pathname, search } = useLocation()
  const id = /^\/servers\/([1-9]\d*)$/.exec(pathname)?.[1]
  const nativeId = /^\/native-runtime\/([a-z0-9][a-z0-9-]{0,47})$/.exec(pathname)?.[1]
  const currentTab = nativeTab(nativeId ? new URLSearchParams(search).get('tab') : pathname.slice(1))
  const [open, setOpen] = useState(false)
  const [jump, setJump] = useState(false)
  const [compact, setCompact] = useState(() => {
    try { return localStorage.getItem(railKey) === '1' } catch { return false }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  function toggleRail() {
    setCompact(!compact)
    try { localStorage.setItem(railKey, compact ? '0' : '1') } catch { /* optional preference */ }
  }
  useEffect(() => {
    function handleKeys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (event.key === 'Escape') setOpen(false)
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey) return
      if (document.querySelector('[role="alertdialog"], [role="dialog"]')) return
      event.preventDefault()
      setOpen(false)
      setJump(value => !value)
    }
    window.addEventListener('keydown', handleKeys)
    return () => window.removeEventListener('keydown', handleKeys)
  }, [])
  async function exit() {
    if (busy) return; setBusy(true); setError(null)
    try { await logout(); onLogout() } catch (failure) { setError(failure) } finally { setBusy(false) }
  }
  function destination(path: string) {
    if (path === '/item-generator') return nativeId ? path + '?native=' + nativeId : vuePath(path, id)
    const tab = nativeTab(path.slice(1))
    if (tab === 'overview') return path
    return nativeId ? nativePath(nativeId, tab) : vuePath(path, id)
  }
  const navigation = groups.map(group => ({ ...group, items: group.items.map(([label, path, icon]) => ({
    label, path, icon, to: destination(path), detail: group.label,
  })) }))
  const activePath = nativeId ? (['overview', 'console', 'files'].includes(currentTab) ? '/native-runtime' : `/${currentTab}`) : id ? '/servers' : pathname
  const railLabel = compact ? '展开侧栏' : '收起侧栏'
  return <div className={`app-shell${compact ? ' compact-nav' : ''}`}>
    {open && <button className="sidebar-backdrop" aria-label="关闭导航" onClick={() => setOpen(false)} />}
    <aside id="sidebar" className={`sidebar${open ? ' open' : ''}`}>
      <Link className="brand" aria-label="MC Manager" to="/dashboard" onClick={() => setOpen(false)}><Brand /></Link>
      <nav className="navigation" aria-label="主导航">
        {navigation.map(group => <div className="navigation-group" key={group.label}>
          <p className="navigation-label">{group.label}</p>
          {group.items.map(({ label, path, icon, to }) => <Link key={path} aria-label={label} title={compact ? label : undefined}
            className={`navigation-link${activePath === path ? ' active' : ''}`} aria-current={activePath === path ? 'page' : undefined}
            to={to} onClick={() => setOpen(false)}>
            <span className="navigation-symbol"><PanelIcon name={icon} /></span><span className="nav-text">{label}</span>
          </Link>)}
        </div>)}
      </nav>
      <div className="sidebar-footer">
        <div className="user-avatar" title={user.username}>{user.username.slice(0, 1).toUpperCase()}</div>
        <div className="user-summary"><strong>{user.username}</strong><span>{user.role === 'viewer' ? '只读账号' : '管理员'}</span></div>
        <button className="icon-button" aria-label="退出登录" title="退出登录" disabled={busy} onClick={exit}><PanelIcon name="exit" /></button>
      </div>
    </aside>
    <main className="main-content">
      <header className="topbar">
        <div className="topbar-title">
          <button className="icon-button menu-toggle" aria-label="打开导航" aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen(true)}>☰</button>
          <button className="icon-button rail-toggle" title={railLabel} aria-label={railLabel} aria-controls="sidebar" aria-expanded={!compact} onClick={toggleRail}><PanelIcon name="sidebar" /></button>
          <div><p className="topbar-context">MC MANAGER / 控制台</p><h1>{id ? '服务器详情' : title}</h1></div>
        </div>
        <button className="jump-trigger" aria-label="快速跳转" aria-haspopup="dialog" aria-keyshortcuts="Control+k Meta+k" onClick={() => setJump(true)}>
          <PanelIcon name="search" /><span>搜索页面或实例</span><kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
        </button>
      </header>
      <section className="page-content">{error != null && <ErrorNotice error={error} />}{children}</section>
    </main>
    {jump && <QuickJump tab={currentTab} onClose={() => setJump(false)} onExpired={onLogout} pages={[
      ...(nativeId ? [
        { label: '实例概览', to: nativePath(nativeId), icon: 'cube' as const, detail: nativeId },
        { label: '终端', to: nativePath(nativeId, 'console'), icon: 'terminal' as const, detail: nativeId },
        { label: '文件管理', to: nativePath(nativeId, 'files'), icon: 'folder' as const, detail: nativeId },
      ] : []),
      ...navigation.flatMap(group => group.items),
    ]} />}
  </div>
}
function ServerList({ onExpired }: { onExpired: () => void }) {
  const [data, setData] = useState<Server[] | null>(null); const [native, setNative] = useState<import('./api/client').NativeInstance[] | null>(null); const [error, setError] = useState<unknown>(null); const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController(); setData(null); setNative(null); setError(null)
    Promise.allSettled([listServers(controller.signal), listNativeInstances(controller.signal)]).then(([legacy, own]) => {
      if (controller.signal.aborted) return
      const failures = [legacy, own].filter(result => result.status === 'rejected')
      if (failures.some(result => result.status === 'rejected' && result.reason instanceof ApiError && result.reason.status === 401)) { onExpired(); return }
      setData(legacy.status === 'fulfilled' ? legacy.value : null)
      setNative(own.status === 'fulfilled' ? own.value : null)
      if (legacy.status === 'rejected' && own.status === 'rejected') setError(legacy.reason)
    }); return () => controller.abort()
  }, [attempt])
  const total = (data?.length ?? 0) + (native?.length ?? 0)
  return <><div className="page-intro"><div><p className="eyebrow">实例总览</p><h2>全部服务器</h2><p className="muted">统一查看原生运行时与已连接的 MCSManager 实例。</p></div><div className="detail-toolbar"><Link className="secondary-button button-link" to="/native-runtime?create=1">创建原生实例</Link><Link className="secondary-button button-link" to="/nodes">节点设置</Link></div></div>{error && <ErrorNotice error={error} retry={() => setAttempt(value => value + 1)} />}{data === null && native === null && !error ? <p role="status">正在加载实例…</p> : !total && !error ? <div className="empty-state"><h3>暂无服务器实例</h3><p className="muted">创建原生实例，或连接 MCSManager 节点。</p><Link className="primary-button button-link" to="/native-runtime?create=1">创建原生实例</Link></div> : <>
    {!!native?.length && <section className="detail-section"><h3>原生实例 <span className="muted">{native.length}</span></h3><div className="table-scroll"><table className="data-table"><thead><tr><th>名称</th><th>版本</th><th>状态</th><th>运行服务</th><th>实例 ID</th></tr></thead><tbody>{native.map(instance => <tr key={`native:${instance.id}`}><td className="server-name"><Link className="table-link" to={nativePath(instance.id)}>{instance.name}</Link></td><td>{instance.version || 'Java 服务端'}</td><td><span className={`server-status${instance.state === 'running' ? ' running' : ''}`}>{nativeStatus(instance.state)}</span></td><td>Go 运行时</td><td className="id-cell"><code className="meta-badge">{instance.id}</code></td></tr>)}</tbody></table></div></section>}
    {!!data?.length && <section className="detail-section"><h3>MCSManager 实例 <span className="muted">{data.length}</span></h3><div className="table-scroll"><table className="data-table"><thead><tr><th>名称</th><th>版本</th><th>状态</th><th>实例 ID</th><th>守护进程 ID</th></tr></thead><tbody>{data.map(server => <tr key={`mcsm:${server.id}`}><td className="server-name"><Link className="table-link" to={`/servers/${server.id}`}>{server.name}</Link></td><td>{server.reported_version || '未识别'}</td><td><span className={`server-status${server.last_status === '3' ? ' running' : ''}`}>{statusText(server.last_status)}</span></td><td className="id-cell"><code className="meta-badge">{server.remote_instance_id}</code></td><td className="id-cell">{server.remote_daemon_id}</td></tr>)}</tbody></table></div></section>}
  </>}</>
}
function Backups({ onExpired, role }: { onExpired: () => void; role: User['role'] }) {
  const location = useLocation()
  const initial = new URLSearchParams(location.search).get('server') || ''
  const [servers, setServers] = useState<Server[]>([])
  const [serverId, setServerId] = useState(initial)
  const [capability, setCapability] = useState<BackupCapability | null>(null)
  const [jobs, setJobs] = useState<BackupJob[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [pending, setPending] = useState<{ id: string; directories: string[] } | null>(null)
  const [loading, setLoading] = useState(false); const [sending, setSending] = useState(false)
  const [error, setError] = useState<unknown>(null); const [notice, setNotice] = useState('')
  const generation = useRef(0); const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const active = jobs.some(job => ['queued', 'running'].includes(job.status))
  const busy = loading || sending
  const parsedId = /^[1-9]\d*$/.test(serverId) && Number.isSafeInteger(Number(serverId)) ? Number(serverId) : 0
  const selectedServer = servers.find(server => server.id === parsedId)
  function stopPolling() { clearTimeout(timer.current); timer.current = undefined }
  function schedule(ticket: number) {
    stopPolling()
    if (ticket !== generation.current || !parsedId) return
    timer.current = setTimeout(() => { void poll(ticket) }, 3000)
  }
  async function poll(ticket: number) {
    try {
      const history = await getBackups(parsedId)
      if (ticket !== generation.current) return
      for (const job of history.filter(row => ['queued', 'running', 'unknown'].includes(row.status))) {
        const result = await getBackup(parsedId, job.id)
        if (ticket !== generation.current) return
        setJobs(rows => rows.map(row => row.id === result.id ? result : row))
      }
      if (ticket === generation.current) {
        const current = await getBackups(parsedId)
        if (ticket !== generation.current) return
        setJobs(current)
        if (current.some(row => ['queued', 'running'].includes(row.status))) schedule(ticket)
      }
    } catch (failure) {
      if (ticket === generation.current) setError(failure)
    }
  }
  async function refresh() {
    const ticket = ++generation.current; stopPolling(); setError(null)
    if (!parsedId) { setCapability(null); setJobs([]); return }
    setLoading(true)
    const results = await Promise.allSettled([getBackupCapability(parsedId), getBackups(parsedId)])
    if (ticket !== generation.current) return
    const [cap, history] = results
    if (cap.status === 'fulfilled') {
      setCapability(cap.value)
      setSelected(current => {
        const available = current.filter(name => cap.value.directories?.includes(name))
        return available.length ? available : cap.value.suggested_directory ? [cap.value.suggested_directory] : []
      })
    } else setCapability(null)
    if (history.status === 'fulfilled') setJobs(history.value)
    else setJobs([])
    const failure = cap.status === 'rejected' ? cap.reason : history.status === 'rejected' ? history.reason : null
    if (failure instanceof ApiError && failure.status === 401) onExpired()
    else setError(failure)
    setLoading(false)
    if (history.status === 'fulfilled') setTimeout(() => schedule(ticket), 0)
  }
  useEffect(() => { void listServers().then(setServers).catch(failure => { if (failure instanceof ApiError && failure.status === 401) onExpired(); else setError(failure) }) }, [])
  useEffect(() => { void refresh(); return () => { generation.current++; stopPolling() } }, [serverId])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!parsedId || !capability?.available || role !== 'admin' || !selected.length || active || busy) return
    const directories = pending?.directories ?? [...selected].sort()
    if (!await confirmAction(`确认备份“${selectedServer?.name || parsedId}”？\n文件夹：${directories.join('、')}\n归档保存在远端实例根目录。`)) return
    let requestId = pending?.id
    if (!requestId) {
      const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128
      const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
      requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
      setPending({ id: requestId, directories })
    }
    setSending(true); setError(null); setNotice('')
    try {
      const result = await createBackup(parsedId, requestId, directories)
      setJobs(rows => [result, ...rows.filter(row => row.id !== result.id)]); setPending(null); setNotice(result.message)
      setTimeout(() => schedule(generation.current), 0)
    } catch (failure) {
      if (failure instanceof ApiError && failure.status >= 400 && failure.status < 500) setPending(null)
      setError(failure)
    } finally { setSending(false) }
  }
  const labels: Record<string, string> = { queued: '等待执行', running: '备份中', succeeded: '已完成', failed: '失败', unknown: '结果未知' }
  return <><div className="page-intro"><div><p className="eyebrow">世界文件</p><h2>备份</h2><p className="muted">选择世界目录，通过 MCSManager 创建 ZIP 归档。</p></div></div>
    <div className="management-toolbar"><ServerPicker label="服务器" servers={servers} value={serverId} onChange={setServerId} disabled={sending} /><button className="secondary-button" disabled={!parsedId || busy} onClick={() => void refresh()}>{loading ? '正在读取…' : '刷新能力和任务'}</button></div>
    {error != null && <ErrorNotice error={error} retry={() => void refresh()} />}{notice && <p role="status" className="notice-banner">{notice}</p>}{role !== 'admin' && <p className="muted">当前账号为只读用户，可以查看备份能力和任务。</p>}{capability && <p className={capability.available ? 'notice-banner' : 'remote-warning'}>{capability.message}</p>}
    {role === 'admin' && !!capability?.directories?.length && <form className="form-panel management-form" onSubmit={submit}><h3>选择世界文件夹</h3><fieldset className="form-fields backup-directories" disabled={busy || active || !!pending}>{capability.directories.map(name => <label className="checkbox-label" key={name}><input type="checkbox" checked={selected.includes(name)} onChange={event => setSelected(current => event.target.checked ? [...current, name] : current.filter(value => value !== name))} />{name}</label>)}</fieldset><p className="field-help">归档只包含已选维度的目录，不包含服务器配置和程序文件。</p><PanelNote warning>备份前请先停服。备份期间无法启动、重启服务器或删除节点。</PanelNote><button className="primary-button" disabled={!capability.available || !selected.length || active || busy}>{sending ? '正在提交…' : pending ? '核对后重试原请求' : '创建备份'}</button></form>}
    <section className="detail-section"><h3>最近备份任务</h3>{!jobs.length ? <p className="muted">{loading ? '正在读取任务…' : '暂无备份任务。'}</p> : <ul className="backup-jobs">{jobs.map(job => <li className="detail-card" key={job.id}><div className="action-bar"><strong>{labels[job.status] || job.status}</strong><time>{new Date(job.created_at).toLocaleString()}</time></div><p className="backup-path">{job.archive}</p><p className="muted">目录：{job.directories.join('、')}</p><p className={job.status === 'failed' || job.status === 'unknown' ? 'form-error' : 'muted'}>{job.message}</p></li>)}</ul>}<p className="field-help">可在 MCSManager 文件管理中检查归档。结果未知的任务不能视为有效备份。</p></section>
  </>
}
export function ServerDetail({ onExpired }: { onExpired: () => void }) {
  const { id = '' } = useParams()
  const valid = /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
  const [data, setData] = useState<Detail | null>(null); const [error, setError] = useState<unknown>(null); const [busy, setBusy] = useState(false)
  const generation = useRef(0); const pending = useRef<AbortController | null>(null)
  async function load(refresh: boolean) {
    const sequence = ++generation.current
    pending.current?.abort(); const controller = new AbortController(); pending.current = controller
    setBusy(true); setError(null)
    try { const result = await getServer(id, refresh, controller.signal); if (sequence === generation.current) setData(result) }
    catch (failure) { if (sequence === generation.current && !controller.signal.aborted) { if (failure instanceof ApiError && failure.status === 401) onExpired(); else setError(failure) } }
    finally { if (sequence === generation.current) setBusy(false) }
  }
  useEffect(() => {
    setData(null); setError(null)
    if (valid) void load(false)
    return () => { ++generation.current; pending.current?.abort() }
  }, [id])
  if (!valid) return <><p role="alert" className="form-error">服务器标识无效。</p><Link to="/servers">返回列表</Link><a href="/servers">返回 Vue</a></>
  return <><div className="page-intro"><div><p className="eyebrow">实例详情</p><h2>{data?.name || '服务器详情'}</h2><p className="muted">{data?.node_name || '查看实例与节点状态'}</p></div><div className="detail-toolbar"><Link className="secondary-button button-link" to="/servers">返回列表</Link><button className="secondary-button" disabled={busy} onClick={() => void load(true)}>{busy ? '刷新中…' : '刷新状态'}</button></div></div><div className="preview-links"><a className="secondary-button button-link" href={`/servers/${id}`}>返回 Vue 详情 / 管理操作</a></div>{error != null && <ErrorNotice error={error} retry={() => void load(false)} />}{busy && <p role="status">正在读取状态…</p>}{data && <>{data.remote_error_code && <p className="remote-warning" role="alert">{data.remote_error_message || '远端状态暂不可用，展示本地缓存。'}（{data.remote_error_code}）</p>}<dl className="detail-grid">{[['状态', statusText(data.remote_status ?? data.last_status)], ['Minecraft 版本', data.reported_version || '未识别'], ['在线玩家', players(data.current_players, data.max_players)], ['磁盘占用', bytes(data.disk_usage)]].map(([label, value]) => <div className="detail-card" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><section className="detail-section"><h3>实例信息</h3><div className="detail-meta"><span>节点：<strong>{data.node_name}</strong></span><span>实例类型：<strong>{data.instance_type || '未识别'}</strong></span><span>Daemon ID：<strong>{data.remote_daemon_id}</strong></span><span>实例 ID：<strong>{data.remote_instance_id}</strong></span></div>{data.process_info && <pre>{JSON.stringify(data.process_info, null, 2)}</pre>}</section><p className="notice-banner">管理操作在 Vue 详情中执行；本页仅在打开详情或手动刷新时读取状态。</p></>}</>
}
