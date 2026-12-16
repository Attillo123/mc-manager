import type { NativeInstance } from './api/client'

export function firstFreePort(instances: NativeInstance[]) {
  const used = new Set(instances.map(instance => instance.port))
  for (let port = 25565; port <= 25664; port++) {
    if (!used.has(port)) return String(port)
  }
  return ''
}

export function portError(port: number, instances: NativeInstance[] = []) {
  if (!Number.isInteger(port) || port < 25565 || port > 25664) return '请输入 25565–25664 之间的整数端口。'
  return instances.some(instance => instance.port === port) ? `端口 ${port} 已被其他实例占用，请更换端口。` : ''
}
