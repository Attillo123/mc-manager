import { afterEach, describe, expect, it, vi } from 'vitest'
import api, { getToolOptions, type ToolOptions } from '../src/services/api'

const options: ToolOptions = { version: '26.3', available: true, message: null, items: [], blocks: [], effects: [], structures: [], biomes: [], pois: [] }

afterEach(() => vi.restoreAllMocks())

describe('版本数据缓存', () => {
  it('按服务器复用数据和进行中的请求，并支持强制刷新', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: options })
    expect(await Promise.all([getToolOptions(1), getToolOptions(1)])).toEqual([options, options])
    await getToolOptions(1)
    await getToolOptions(2)
    expect(get).toHaveBeenCalledTimes(2)
    await getToolOptions(1, true)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('请求失败不写入缓存，下次可以重试', async () => {
    const get = vi.spyOn(api, 'get').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: options })
    await expect(getToolOptions(503)).rejects.toThrow('offline')
    expect(await getToolOptions(503)).toEqual(options)
    expect(get).toHaveBeenCalledTimes(2)
  })
})
