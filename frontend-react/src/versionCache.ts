import { useEffect, useState } from 'react'
import type { Preparation } from './api/client'

type Data = Preparation & { available: boolean; version: string | null; message?: string | null }

// Cache definitions only. World-specific values and command receipts are never cached.
export function versionCache<T extends Data>(fetchData: (id: string) => Promise<T>) {
  const entries = new Map<string, { expires: number; request: Promise<T>; result?: T }>()
  return function useVersionData(id: string, version?: string) {
    const key = `${id}:${version ?? ''}`
    const cached = entries.get(key)
    const [data, setData] = useState<T | undefined>(() => cached && cached.expires > Date.now() ? cached.result : undefined)
    const [error, setError] = useState('')
    const [attempt, retry] = useState(0)
    useEffect(() => {
      let disposed = false
      let timer: ReturnType<typeof setTimeout>
      async function load() {
        let entry = entries.get(key)
        if (!entry || entry.expires <= Date.now()) {
          entry = { expires: Date.now() + 300000, request: fetchData(id) }
          entries.set(key, entry)
          if (entries.size > 6) entries.delete(entries.keys().next().value!)
        }
        try {
          const result = await entry.request
          if (version && result.version !== version) throw new Error('实例版本已变化，请刷新实例。')
          if (result.available && !result.preparation) entry.result = result
          else if (entries.get(key) === entry) entries.delete(key)
          if (disposed) return
          setData(result)
          if (result.preparation === 'pending') timer = setTimeout(load, 4000)
        } catch (failure) {
          if (entries.get(key) === entry) entries.delete(key)
          if (!disposed) setError(failure instanceof Error ? failure.message : '读取版本数据失败。')
        }
      }
      setError('')
      void load()
      return () => { disposed = true; clearTimeout(timer) }
    }, [key, id, version, attempt])
    return { data, message: error || data?.message || '正在读取版本数据…',
      canRetry: !!error || data?.preparation === 'failed', reload: () => { entries.delete(key); retry(n => n + 1) } }
  }
}
