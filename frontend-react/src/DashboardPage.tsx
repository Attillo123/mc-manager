import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError, checkHealth, listNodes, listServers, type NodeSummary, type Server } from './api/client'
import { vuePath } from './paths'

type DashboardPageProps = { onExpired: () => void }

type DashboardData = {
  health: string
  database: string
  nodes: NodeSummary[] | null
  servers: Server[] | null
  failed: boolean
}

const initialData: DashboardData = {
  health: '检查中',
  database: '检查中',
  nodes: null,
  servers: null,
  failed: false,
}

export function DashboardPage({ onExpired }: DashboardPageProps) {
  const [data, setData] = useState(initialData)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const connectedNodes = data.nodes?.filter(node => node.last_test_status === 'success').length ?? 0
  const runningServers = data.servers?.filter(server => server.last_status === '3').length ?? 0
  const firstServerId = data.servers?.[0]?.id

  useEffect(() => {
    const controller = new AbortController()
    setData(initialData)
    setLoading(true)

    Promise.allSettled([
      checkHealth(controller.signal),
      listNodes(controller.signal),
      listServers(controller.signal),
    ]).then(([healthResult, nodesResult, serversResult]) => {
      if (controller.signal.aborted) return

      const results = [healthResult, nodesResult, serversResult]
      const unauthorized = results.some(result => result.status === 'rejected' && result.reason instanceof ApiError && result.reason.status === 401)
      if (unauthorized) {
        setData({ ...initialData, health: '未连接', database: '未连接', failed: true })
        onExpired()
        return
      }

      const failed = results.some(result => result.status === 'rejected')
      setData({
        health: healthResult.status === 'fulfilled' && healthResult.value.status === 'ok' ? '正常' : healthResult.status === 'fulfilled' ? '异常' : '未连接',
        database: healthResult.status === 'fulfilled' && healthResult.value.database === 'ok' ? '正常' : healthResult.status === 'fulfilled' ? '异常' : '未连接',
        nodes: nodesResult.status === 'fulfilled' ? nodesResult.value : null,
        servers: serversResult.status === 'fulfilled' ? serversResult.value : null,
        failed,
      })
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })

    return () => controller.abort()
  }, [attempt, onExpired])

  const nodesHref = '/nodes'
  const playersHref = firstServerId ? vuePath('/players', String(firstServerId)) : nodesHref
  const backupsHref = firstServerId ? `/backups?server=${firstServerId}` : nodesHref
  const catalogHref = firstServerId ? vuePath('/catalog', String(firstServerId)) : '/catalog'
  const toolsHref = firstServerId ? vuePath('/tools', String(firstServerId)) : '/tools'

  return <>
    <section className="dashboard-hero">
      <div>
        <p className="eyebrow">MINECRAFT 管理概览</p>
        <h2>{loading ? '正在读取管理概况' : data.servers?.length ? `${runningServers} 个服务器正在运行` : data.servers ? '开始管理你的 Minecraft 服务器' : '暂时无法读取服务器概况'}</h2>
        <p className="muted">{data.servers?.length ? `已同步 ${data.servers.length} 个实例，玩家、世界规则和备份都可以在这里管理。` : '连接 MCSManager 节点并同步实例，即可集中管理你的服务器。'}</p>
      </div>
      <a className="primary-button button-link" href={nodesHref}>{data.nodes?.length ? '管理 MCSManager 节点' : data.nodes ? '添加 MCSManager 节点' : '管理 MCSManager 节点'}</a>
    </section>

    <div className="overview-grid">
      <article className="status-card">
        <span className="status-label">服务器实例</span>
        <strong>{data.servers ? data.servers.length : '—'}</strong>
        <small>从 MCSManager 同步</small>
      </article>
      <article className="status-card">
        <span className="status-label">运行中的实例</span>
        <strong>{data.servers ? runningServers : '—'}</strong>
        <small>基于最近一次实例状态</small>
      </article>
      <article className="status-card">
        <span className="status-label">已连接节点</span>
        <strong>{data.nodes ? `${connectedNodes} / ${data.nodes.length}` : '—'}</strong>
        <small>通过最近一次连接测试</small>
      </article>
      <article className={`status-card${data.health === '正常' ? ' healthy' : ''}`}>
        <span className="status-label">后端 API</span>
        <strong>{data.health}</strong>
        <small>数据库：{data.database}</small>
      </article>
    </div>

    {!loading && data.failed && <div className="remote-warning" role="alert">部分概况暂时无法读取，请检查后端连接后刷新页面。 <button className="secondary-button" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button></div>}

    <div className="overview-lower">
      <section className="overview-panel">
        <p className="eyebrow">快捷入口</p>
        <h3>服务器管理</h3>
        <p className="muted">查看实例状态，或进入具体实例的管理页面。</p>
        <div className="quick-links">
          <Link className="quick-link" to="/servers"><span>浏览服务器实例</span><span aria-hidden="true">→</span></Link>
          <a className="quick-link" href={playersHref}><span>{firstServerId ? '管理在线玩家' : '同步第一个服务器'}</span><span aria-hidden="true">→</span></a>
          {firstServerId ? <Link className="quick-link" to={backupsHref}><span>世界文件备份</span><span aria-hidden="true">→</span></Link> : <a className="quick-link" href={nodesHref}><span>世界文件备份</span><span aria-hidden="true">→</span></a>}
        </div>
      </section>
      <section className="overview-panel">
        <p className="eyebrow">版本资源</p>
        <h3>Minecraft Java Edition</h3>
        <p className="muted">物品、方块与 Buff 图鉴按服务器的实际版本加载。当前内置 26.3 版本资源。</p>
        <div className="quick-links">
          <a className="quick-link" href={catalogHref}><span>打开版本图鉴</span><span aria-hidden="true">→</span></a>
          <a className="quick-link" href={toolsHref}><span>使用管理工具</span><span aria-hidden="true">→</span></a>
        </div>
      </section>
    </div>

    {!loading && data.servers?.length === 0 && <section className="empty-state">
      <div className="empty-icon" aria-hidden="true">+</div>
      <h3>还没有同步服务器</h3>
      <p className="muted">管理员添加 MCSManager 节点后，服务器实例会出现在这里。</p>
    </section>}
  </>
}
