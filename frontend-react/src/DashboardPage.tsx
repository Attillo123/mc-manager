import { nativePath, nativeStatus } from './paths'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, checkHealth, listNativeInstances, listNodes, listServers, type NativeInstance, type NodeSummary, type Server } from './api/client'
import { statusText } from './paths'

type DashboardPageProps = { onExpired: () => void }

type DashboardData = {
  health: string
  database: string
  nodes: NodeSummary[] | null
  servers: Server[] | null
  nativeInstances: NativeInstance[] | null
  failed: boolean
}

const initialData: DashboardData = {
  health: '检查中',
  database: '检查中',
  nodes: null,
  servers: null,
  nativeInstances: null,
  failed: false,
}

function WorldMark() {
  return <svg className="world-mark" viewBox="0 0 440 330" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="island-top" x1="110" y1="54" x2="339" y2="204" gradientUnits="userSpaceOnUse"><stop stopColor="#C6F27B"/><stop offset="1" stopColor="#67A96D"/></linearGradient>
      <linearGradient id="island-side" x1="219" y1="166" x2="219" y2="280" gradientUnits="userSpaceOnUse"><stop stopColor="#426D50"/><stop offset="1" stopColor="#172D30"/></linearGradient>
      <linearGradient id="water" x1="49" y1="187" x2="373" y2="294" gradientUnits="userSpaceOnUse"><stop stopColor="#295C67"/><stop offset="1" stopColor="#142C3A"/></linearGradient>
      <pattern id="grid" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="skewY(-30)"><path d="M22 0H0V22" stroke="#A6D782" strokeOpacity=".12"/></pattern>
    </defs>
    <ellipse cx="218" cy="250" rx="169" ry="38" fill="#74C9B1" fillOpacity=".08"/>
    <path d="m52 182 166-96 168 96-166 97L52 182Z" fill="url(#water)" stroke="#5DB39C" strokeOpacity=".4"/>
    <path d="m52 182 168 97v22L52 203v-21Z" fill="#163441" stroke="#397B79" strokeOpacity=".5"/>
    <path d="m386 182-166 97v22l166-98v-21Z" fill="#102733" stroke="#397B79" strokeOpacity=".5"/>
    <path d="m100 156 118-68 120 68-118 69-120-69Z" fill="url(#island-top)" stroke="#D7FFA0" strokeOpacity=".65"/>
    <path d="m100 156 120 69v45l-120-70v-44Z" fill="url(#island-side)"/>
    <path d="m338 156-118 69v45l118-69v-45Z" fill="#25463D"/>
    <path d="m100 156 118 69 120-69-120-68-118 68Z" fill="url(#grid)"/>
    <path d="m165 119 52-30 50 29-51 30-51-29Z" fill="#E8F9B6" fillOpacity=".9"/>
    <path d="m165 119 51 29v40l-51-30v-39Z" fill="#759E66"/>
    <path d="m267 118-51 30v40l51-30v-40Z" fill="#497054"/>
    <path d="m190 93 28-17 28 16-28 17-28-16Z" fill="#E6F3B0"/>
    <path d="m190 93 28 16v30l-28-16V93Z" fill="#78A66D"/>
    <path d="m246 92-28 17v30l28-16V92Z" fill="#456D57"/>
    <path d="m117 158 14-8 13 8-14 8-13-8Z" fill="#EFF9C9"/>
    <path d="m131 166 13-8v15l-13 8v-15Z" fill="#3E6C56"/>
    <path d="m278 168 16-9 15 9-16 9-15-9Z" fill="#E5F8B5"/>
    <path d="m293 177 16-9v17l-16 9v-17Z" fill="#3B6957"/>
    <circle cx="344" cy="75" r="3" fill="#D5F98D"/><circle cx="365" cy="101" r="2" fill="#75D8C0"/><circle cx="80" cy="108" r="2" fill="#D5F98D"/>
    <path d="M344 75h18M353 66v18M76 108h12M82 102v12" stroke="#D5F98D" strokeOpacity=".6"/>
  </svg>
}

export function DashboardPage({ onExpired }: DashboardPageProps) {
  const [data, setData] = useState(initialData)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const connectedNodes = data.nodes?.filter(node => node.last_test_status === 'success').length ?? 0
  const native = data.nativeInstances ?? []
  const nativeRunning = native.filter(instance => instance.state === 'running').length
  const runningServers = (data.servers?.filter(server => server.last_status === '3').length ?? 0) + nativeRunning
  const totalInstances = (data.servers?.length ?? 0) + native.length
  const firstServerId = data.servers?.[0]?.id

  useEffect(() => {
    const controller = new AbortController()
    setData(initialData)
    setLoading(true)

    Promise.allSettled([
      checkHealth(controller.signal),
      listNodes(controller.signal),
      listServers(controller.signal),
      listNativeInstances(controller.signal),
    ]).then(([healthResult, nodesResult, serversResult, nativeResult]) => {
      if (controller.signal.aborted) return

      const results = [healthResult, nodesResult, serversResult, nativeResult]
      const unauthorized = results.some(result => result.status === 'rejected' && result.reason instanceof ApiError && result.reason.status === 401)
      if (unauthorized) {
        setData({ ...initialData, health: '未连接', database: '未连接', failed: true })
        onExpired()
        return
      }

      setData({
        health: healthResult.status === 'fulfilled' && healthResult.value.status === 'ok' ? '正常' : healthResult.status === 'fulfilled' ? '异常' : '未连接',
        database: healthResult.status === 'fulfilled' && healthResult.value.database === 'ok' ? '正常' : healthResult.status === 'fulfilled' ? '异常' : '未连接',
        nodes: nodesResult.status === 'fulfilled' ? nodesResult.value : null,
        servers: serversResult.status === 'fulfilled' ? serversResult.value : null,
        nativeInstances: nativeResult.status === 'fulfilled' ? nativeResult.value : null,
        failed: [healthResult, nodesResult, serversResult].some(result => result.status === 'rejected'),
      })
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })

    return () => controller.abort()
  }, [attempt, onExpired])

  const playersHref = firstServerId ? `/players?server=${firstServerId}` : '/nodes'
  const backupsHref = firstServerId ? `/backups?server=${firstServerId}` : '/nodes'

  return <div className="dashboard-page">
    <section className="dashboard-hero">
      <div className="dashboard-copy">
        <div className="dashboard-kicker"><span className="live-pulse" /> CONTROL ROOM <span className="kicker-divider">/</span> MINECRAFT JAVA</div>
        <h2>{loading ? '正在读取你的世界' : totalInstances ? <>世界已就绪。<br /><span>{runningServers} 台服务器在线。</span></> : (data.servers || data.nativeInstances) ? <>搭建你的<br /><span>方块世界。</span></> : <>正在连接<br /><span>服务器群组。</span></>}</h2>
        <p className="dashboard-lede">{totalInstances ? `当前管理 ${totalInstances} 台实例。状态、玩家与世界数据都在这里。` : '连接一个 MCSManager 节点，开始把所有 Minecraft 实例收入掌控。'}</p>
        <div className="dashboard-actions">
          <Link className="primary-button button-link dashboard-primary" to="/servers">查看服务器 <span aria-hidden="true">↗</span></Link>
          <Link className="dashboard-text-link" to="/nodes">{data.nodes?.length ? '管理节点' : '连接节点'} <span aria-hidden="true">→</span></Link>
        </div>
      </div>
      <div className="dashboard-art-wrap"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-caption"><span className="art-caption-dot"/><span>YOUR WORLD<br/><strong>YOUR RULES</strong></span></div><WorldMark/><div className="art-coordinate">OVERWORLD <span>·</span> JAVA EDITION</div></div>
      <div className="hero-index"><span>01</span> / OVERVIEW</div>
    </section>

    <div className="dashboard-section-heading"><div><p className="eyebrow">SERVER OVERVIEW</p><h3>运行概况</h3></div><span className="overview-updated"><span className="live-pulse"/> 实例最近同步状态</span></div>
    <div className="overview-grid">
      <article className="status-card stat-servers"><span className="stat-index">01</span><span className="status-label">服务器实例</span><strong>{data.servers || data.nativeInstances ? String(totalInstances).padStart(2, '0') : '—'}</strong><small><span className="stat-mark"/> 已同步实例</small><span className="stat-watermark" aria-hidden="true">▦</span></article>
      <article className="status-card stat-running"><span className="stat-index">02</span><span className="status-label">正在运行</span><strong>{data.servers || data.nativeInstances ? String(runningServers).padStart(2, '0') : '—'}</strong><small><span className="stat-mark"/> 最近状态</small><span className="stat-watermark" aria-hidden="true">◉</span></article>
      <article className="status-card stat-nodes"><span className="stat-index">03</span><span className="status-label">在线节点</span><strong>{data.nodes ? <>{String(connectedNodes).padStart(2, '0')}<i> / {String(data.nodes.length).padStart(2, '0')}</i></> : '—'}</strong><small><span className="stat-mark"/> 连接测试通过</small><span className="stat-watermark" aria-hidden="true">⌘</span></article>
      <article className={`status-card stat-api${data.health === '正常' ? ' healthy' : ''}`}><span className="stat-index">04</span><span className="status-label">系统健康</span><strong className="health-value">{loading ? '检查中' : data.health}</strong><small><span className="stat-mark"/> 数据库：{data.database}</small><span className="stat-watermark" aria-hidden="true">⌁</span></article>
    </div>

    {!loading && data.failed && <div className="remote-warning" role="alert">部分概况暂时无法读取，请检查后端连接后刷新页面。 <button className="secondary-button" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button></div>}

    <div className="dashboard-content-grid">
      <section className="overview-panel server-overview-panel">
        <div className="panel-heading"><div><p className="eyebrow">YOUR INSTANCES</p><h3>服务器群组</h3></div><Link className="panel-link" to="/servers">全部实例 <span aria-hidden="true">↗</span></Link></div>
        {data.servers?.length ? <div className="dashboard-server-list">{data.servers.slice(0, 4).map(server => <Link className="dashboard-server-row" to={`/servers/${server.id}`} key={server.id}><span className={`server-cube${server.last_status === '3' ? ' online' : ''}`} aria-hidden="true"><i/></span><span className="server-row-copy"><strong>{server.name}</strong><small>{server.reported_version || '版本未识别'} <span>·</span> 节点 {server.node_id}</small></span><span className={`instance-state${server.last_status === '3' ? ' is-running' : ''}`}><i/>{statusText(server.last_status)}</span><span className="row-arrow" aria-hidden="true">↗</span></Link>)}</div> : loading ? <div className="dashboard-server-loading" role="status">正在载入实例列表…</div> : <div className="dashboard-server-empty"><span className="empty-cube" aria-hidden="true">▦</span><div><strong>{data.servers ? '还没有同步服务器' : '服务器列表暂不可用'}</strong><p>{data.servers ? '连接节点并同步实例后，它们会出现在这里。' : '检查节点连接或稍后重试。'}</p></div><Link to="/nodes" aria-label="管理节点">→</Link></div>}
        {data.servers && data.servers.length > 4 && <p className="server-list-footnote">显示最近同步的 4 台，共 {data.servers.length} 台实例</p>}
      </section>
      {native.length > 0 && <section className="overview-panel server-overview-panel">
        <div className="panel-heading"><div><p className="eyebrow">原生运行时</p><h3>原生实例</h3></div><Link className="panel-link" to="/native-runtime">管理原生实例 <span aria-hidden="true">&rarr;</span></Link></div>
        <div className="dashboard-server-list">{native.slice(0, 4).map(instance => <Link className="dashboard-server-row" to={nativePath(instance.id)} key={instance.id}><span className={`server-cube${instance.state === 'running' ? ' online' : ''}`} aria-hidden="true"><i/></span><span className="server-row-copy"><strong>{instance.name}</strong><small>{instance.version || 'Java 服务端'} <span>&#183;</span> {instance.id}</small></span><span className={`instance-state${instance.state === 'running' ? ' is-running' : ''}`}><i/>{nativeStatus(instance.state)}</span><span className="row-arrow" aria-hidden="true">&rarr;</span></Link>)}</div>
      </section>}
      <section className="overview-panel command-panel">
        <div className="panel-heading"><div><p className="eyebrow">QUICK ACCESS</p><h3>管理工具</h3></div><span className="tool-count">05 <small>TOOLS</small></span></div>
        <div className="command-links">
          <Link to={playersHref}><span className="command-icon">♙</span><span><strong>玩家管理</strong><small>在线状态与玩家操作</small></span><b>↗</b></Link>
          <Link to="/tools"><span className="command-icon">⌘</span><span><strong>游戏工具</strong><small>指令、定位与管理</small></span><b>↗</b></Link>
          <Link to="/item-generator"><span className="command-icon">✧</span><span><strong>自定义物品生成器</strong><small>选择物品、配色与附魔</small></span><b>↗</b></Link>
          <Link to="/catalog"><span className="command-icon">▧</span><span><strong>物品图鉴</strong><small>按游戏版本浏览资源</small></span><b>↗</b></Link>
          <Link to={backupsHref}><span className="command-icon">▤</span><span><strong>世界备份</strong><small>查看备份任务与状态</small></span><b>↗</b></Link>
        </div>
        <div className="command-panel-footer"><span className="footer-spark">✳</span> 管理一切，从这里开始。</div>
      </section>
    </div>
  </div>
}
