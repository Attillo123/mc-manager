import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ApiError, getServer, listServers, login, logout, me, type Detail, type Server, type User } from './api/client'
import { bytes, players, safeRedirect, statusText, vuePath } from './paths'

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
  if (error) return <main className="session-loading"><ErrorNotice error={error} retry={() => setAttempt(value => value + 1)} /><a href="/login">返回 Vue 登录</a></main>
  return <Routes>
    <Route path="/login" element={user ? <Navigate replace to={safeRedirect(new URLSearchParams(location.search).get('redirect')).replace('/react', '')} /> : <Login onLogin={setUser} />} />
    <Route path="/servers" element={user ? <Shell user={user} onLogout={expire}><ServerList onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/servers/:id" element={user ? <Shell user={user} onLogout={expire}><ServerDetail onExpired={expire} /></Shell> : <Navigate replace to={"/login?redirect=" + encodeURIComponent(safeRedirect("/react" + location.pathname + location.search))} />} />
    <Route path="/" element={<Navigate replace to="/servers" />} />
    <Route path="*" element={<main className="session-loading"><h1>页面不存在</h1><Link to="/servers">React 实例列表</Link> · <a href="/dashboard">返回 Vue</a></main>} />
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
  return <main className="login-page"><section className="login-panel"><div className="login-brand"><Brand /></div><p className="eyebrow">服务器管理控制台 · React 预览</p><h1>登录管理面板</h1><p className="muted">使用管理员或只读账号继续。</p><form className="login-form" onSubmit={submit}><label>用户名<input name="username" autoComplete="username" maxLength={64} required autoFocus /></label><label>密码<input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>{error != null && <ErrorNotice error={error} />}<button className="primary-button" disabled={busy}>{busy ? '登录中…' : '登录'}</button></form><p className="stage-note">与 Vue 共用登录会话。</p><a href="/login">返回 Vue 登录</a></section></main>
}
const groups = [
  { label: '总览', items: [['仪表盘', '/dashboard', '▦'], ['服务器', '/servers', '▤']] },
  { label: '服务器管理', items: [['玩家', '/players', '♙'], ['管理工具', '/tools', '⚒'], ['世界规则', '/gamerules', '≡'], ['白名单', '/whitelist', '◇'], ['备份', '/backups', '▣']] },
  { label: '资源与设置', items: [['物品图鉴 / Buff', '/catalog', '▧'], ['节点设置', '/nodes', '⌘']] },
]
function Shell({ user, onLogout, children }: { user: User; onLogout: () => void; children: ReactNode }) {
  const location = useLocation()
  const id = /^\/servers\/([1-9]\d*)$/.exec(location.pathname)?.[1]
  const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState<unknown>(null)
  async function exit() {
    if (busy) return; setBusy(true); setError(null)
    try { await logout(); onLogout() } catch (failure) { setError(failure) } finally { setBusy(false) }
  }
  return <div className="app-shell">{open && <button className="sidebar-backdrop" aria-label="关闭导航" onClick={() => setOpen(false)} />}<aside className={`sidebar${open ? ' open' : ''}`}><a className="brand" href="/dashboard"><Brand /></a><nav className="navigation" aria-label="主导航">{groups.map(group => <div className="navigation-group" key={group.label}><p className="navigation-label">{group.label}</p>{group.items.map(([label, path, symbol]) => path === '/servers' ? <Link key={path} className="navigation-link active" to="/servers"><span className="navigation-symbol">{symbol}</span>{label}</Link> : <a key={path} className="navigation-link" href={vuePath(path, group.label === '服务器管理' || path === '/catalog' ? id : undefined)}><span className="navigation-symbol" aria-hidden="true">{symbol}</span>{label}</a>)}</div>)}</nav>{error != null && <div className="logout-error"><ErrorNotice error={error} /></div>}<div className="sidebar-footer"><div className="user-avatar">{user.username.slice(0, 1).toUpperCase()}</div><div className="user-summary"><strong>{user.username}</strong><span>{user.role === 'viewer' ? '只读账号' : '管理员'}</span></div><button className="icon-button" aria-label="退出登录" disabled={busy} onClick={exit}>↪</button></div></aside><main className="main-content"><header className="topbar"><div className="topbar-title"><button className="icon-button menu-toggle" aria-label="打开导航" aria-expanded={open} onClick={() => setOpen(true)}>☰</button><div><p className="topbar-context">MC MANAGER / 控制台</p><h1>服务器{id ? '详情' : ''}</h1></div></div><span className="system-indicator">React 预览</span></header><section className="page-content">{children}</section></main></div>
}
function ServerList({ onExpired }: { onExpired: () => void }) {
  const [data, setData] = useState<Server[] | null>(null); const [error, setError] = useState<unknown>(null); const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController(); setData(null); setError(null)
    listServers(controller.signal).then(setData).catch(failure => {
      if (controller.signal.aborted) return
      if (failure instanceof ApiError && failure.status === 401) onExpired(); else setError(failure)
    }); return () => controller.abort()
  }, [attempt])
  return <><div className="page-intro"><div><p className="eyebrow">实例发现</p><h2>服务器实例</h2><p className="muted">实例来自已同步的 MCSManager daemon。</p></div><a className="secondary-button button-link" href="/nodes">管理节点</a></div><div className="preview-links"><a href="/servers">返回 Vue 实例列表</a></div>{error ? <ErrorNotice error={error} retry={() => setAttempt(value => value + 1)} /> : data === null ? <p role="status">正在加载实例…</p> : !data.length ? <div className="empty-state"><h3>还没有同步服务器</h3><p className="muted">到节点设置中测试连接并同步实例。</p></div> : <div className="table-scroll"><table className="data-table"><thead><tr><th>服务器</th><th>版本</th><th>状态</th><th>实例 ID</th><th>Daemon ID</th></tr></thead><tbody>{data.map(server => <tr key={server.id}><td className="server-name"><Link className="table-link" to={`/servers/${server.id}`}>{server.name}</Link></td><td>{server.reported_version || '未识别'}</td><td><span className={`server-status${server.last_status === '3' ? ' running' : ''}`}>{statusText(server.last_status)}</span></td><td className="id-cell">{server.remote_instance_id}</td><td className="id-cell">{server.remote_daemon_id}</td></tr>)}</tbody></table></div>}</>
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
