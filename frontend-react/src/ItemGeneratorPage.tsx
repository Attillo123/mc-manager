import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ApiError, getNativeCatalog, getNativeInstance, getNativePlayers, getToolOptions, listServers, runNativeAction, type NativeInstance, type Server, type User } from './api/client'
import { confirmAction } from './ConfirmDialog'
import { CustomItemEditor, initialDraft } from './CustomItemEditor'
import { canGive, type CatalogItem } from './ItemCatalogPicker'
import { PanelNote } from './PanelNote'
import { ServerPicker } from './ServerPicker'
import { versionCache } from './versionCache'

const useCatalog = versionCache(async (source: string) => {
  if (source.startsWith('native:')) return getNativeCatalog(source.slice(7))
  if (source) return getToolOptions(Number(source))
  const { default: items } = await import('../../backend/app/data/minecraft/26.3/items.json')
  return { available: true, version: '26.3', items }
})

type Props = { user: User; onExpired: () => void }

export function ItemGeneratorPage({ user, onExpired }: Props) {
  const [params, setParams] = useSearchParams()
  const native = params.get('native') ?? ''
  const server = params.get('server') ?? ''
  const source = /^[a-z0-9][a-z0-9-]{0,47}$/.test(native) ? `native:${native}` : /^[1-9]\d*$/.test(server) ? server : ''
  const [servers, setServers] = useState<Server[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    listServers(controller.signal).then(setServers).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setFailed(true)
    })
    return () => controller.abort()
  }, [onExpired])

  return <>
    <div className="management-toolbar">
      <ServerPicker servers={servers} value={source} label="图鉴与目标实例" emptyLabel="内置图鉴 · Java 26.3（仅生成命令）"
        onChange={id => setParams(id ? { server: id } : {})} onNativeChange={id => setParams({ native: id })} />
      {failed && <PanelNote warning>远程实例列表读取失败，仍可使用内置图鉴。</PanelNote>}
    </div>
    <GeneratorWorkspace key={source} source={source} user={user} onExpired={onExpired} />
  </>
}

function GeneratorWorkspace({ source, user, onExpired }: Props & { source: string }) {
  const nativeId = source.startsWith('native:') ? source.slice(7) : ''
  const { data, message, canRetry, reload } = useCatalog(source)
  const [itemId, setItemId] = useState('minecraft:netherite_sword')
  const [instance, setInstance] = useState<NativeInstance>()
  const [players, setPlayers] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const [attempt, retry] = useState(0)
  const active = useRef(true)
  const admin = user.role === 'admin'
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  useEffect(() => {
    if (!nativeId || !admin) return
    const controller = new AbortController()
    getNativeInstance(nativeId, controller.signal).then(setInstance).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onExpired()
      else setNotice('无法读取原生实例状态，请刷新后重试。')
    })
    return () => controller.abort()
  }, [nativeId, admin, onExpired, attempt])

  const items: readonly CatalogItem[] = data?.items ?? []
  const item = items.find(entry => entry.id === itemId && canGive(entry)) ?? items.find(canGive)
  if (!data?.available || !item) return <div className="management-toolbar" role="status">
    <PanelNote>{data?.available ? '此图鉴暂无可用物品。' : message}</PanelNote>
    {(canRetry || data?.available === false) && <button className="secondary-button" onClick={reload}>重新加载图鉴</button>}
  </div>
  const versionMatches = !!instance?.version && instance.version === data.version
  const ready = admin && instance?.id === nativeId && instance.state === 'running' && instance.ready && versionMatches
  function handleReadError(error: unknown): never {
    if (active.current && error instanceof ApiError && error.status === 401) onExpired()
    throw error
  }
  async function send(command: string) {
    if (!ready || !instance) return false
    setNotice('')
    if (!await confirmAction(`确认在原生实例“${instance.name}”（ID ${nativeId}）执行以下命令？`, command) || !active.current) return false
    const current = await getNativeInstance(nativeId).catch(handleReadError)
    if (!active.current) return false
    if (current.id !== nativeId || current.state !== 'running' || !current.ready || current.version !== instance.version) {
      setInstance(current)
      throw new Error('实例状态或版本已变化，未发送命令。请刷新页面核对。')
    }
    try {
      const receipt = await runNativeAction(nativeId, 'command', { command })
      if (!receipt.success) throw new Error()
      setNotice('命令已发送，请在实例终端核对执行结果。')
      return true
    } catch (error) {
      if (active.current && error instanceof ApiError && error.status === 401) onExpired()
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error
      throw new Error('未取得可靠回执，请先检查实例终端，避免重复发放。')
    }
  }
  const copyNote = !source ? '内置图鉴不连接服务器。选择原生实例后，管理员可确认发放。'
    : !admin ? '当前账号仅可生成和复制命令。' : nativeId ? '实例未就绪或版本不匹配，仅可复制命令。' : undefined
  return <>
    {nativeId && admin && !ready && <button className="secondary-button" onClick={() => { setNotice(''); if (!versionMatches) reload(); retry(n => n + 1) }}>刷新实例状态</button>}
    {notice && <p className="notice-banner" role="status">{notice}</p>}
    <CustomItemEditor item={item} items={items} onPick={setItemId} version={data.version ?? undefined}
      initial={initialDraft('', '1')} disabled={false} players={players} copyNote={copyNote}
      onRefreshPlayers={ready ? async () => setPlayers((await getNativePlayers(nativeId).catch(handleReadError)).players) : undefined}
      onSubmit={ready ? send : undefined} />
  </>
}
