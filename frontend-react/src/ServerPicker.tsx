import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ApiError, listNativeInstances, type NativeInstance, type Server } from './api/client'
import { nativePath, nativeStatus, nativeTab } from './paths'

type Props = {
  servers: Server[]
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  label?: string
  emptyLabel?: string
  onNativeChange?: (id: string) => void
}

export function ServerPicker({ servers, value, onChange, disabled, label = '服务器实例', emptyLabel = '选择服务器', onNativeChange }: Props) {
  const [native, setNative] = useState<NativeInstance[]>([])
  const [error, setError] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const controller = new AbortController()
    listNativeInstances(controller.signal).then(rows => {
      if (!controller.signal.aborted) setNative(rows)
    }).catch(failure => {
      // A 404 is expected on installations without the optional runtime.
      if (!controller.signal.aborted && !(failure instanceof ApiError && failure.status === 404)) setError(true)
    })
    return () => controller.abort()
  }, [])

  function select(key: string) {
    // Even entirely numeric native IDs must never enter the node API.
    const instance = native.find(row => `native:${row.id}` === key)
    if (instance && onNativeChange) onNativeChange(instance.id)
    else if (instance) navigate(nativePath(instance.id, nativeTab(pathname.slice(1))))
    else if (!key || servers.some(server => String(server.id) === key)) onChange(key)
  }

  return <label className="server-picker">
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={event => select(event.target.value)} disabled={disabled}>
      <option value="">{emptyLabel}</option>
      {onNativeChange && value && !native.some(row => 'native:' + row.id === value) && !servers.some(row => String(row.id) === value) &&
        <option disabled value={value}>实例暂不可用（{value}）</option>}
      {native.length > 0 && <optgroup label="原生实例">
        {native.map(row => <option key={row.id} value={`native:${row.id}`}>{row.name} · {nativeStatus(row.state)}（{row.id}）</option>)}
      </optgroup>}
      {servers.length > 0 && <optgroup label="MCSManager 节点">
        {servers.map(server => <option key={server.id} value={server.id}>{server.name}</option>)}
      </optgroup>}
    </select>
    {error && <small role="status">原生实例读取失败，请刷新重试。</small>}
  </label>
}
