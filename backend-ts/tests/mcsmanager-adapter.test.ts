import assert from 'node:assert/strict'
import { test } from 'node:test'
import { McsManagerAdapter, MCSMANAGER_CAPABILITIES, mcsmanagerProvider } from '../src/mcsmanager-adapter.js'
import type { PanelClient } from '../src/panel.js'

test('MCSManager adapter exposes a stable provider identity and declared capabilities', () => {
  assert.deepEqual(mcsmanagerProvider(42), {
    id: 'mcsmanager-node-42',
    kind: 'mcsmanager',
    displayName: 'MCSManager Panel',
    protocolVersion: 1,
    capabilities: MCSMANAGER_CAPABILITIES,
  })
})

test('MCSManager adapter delegates existing operations without transforming results or errors', async () => {
  const calls: unknown[][] = []
  const panel = {
    test: async () => { calls.push(['test']); return { success: true, message: 'MCSManager 连接成功', daemon_count: 1 } },
    instances: async () => { calls.push(['instances']); return [{ daemon_id: 'daemon-a', instance_id: 'server-a', name: 'Fixture', status: '3', reported_version: null }] },
    detail: async (daemon: string, instance: string) => { calls.push(['detail', daemon, instance]); return { daemon_id: daemon, instance_id: instance, name: 'Fixture', instance_type: null, status: '3', reported_version: null, current_players: null, max_players: null, process_info: null, disk_usage: null } },
    lifecycle: async (daemon: string, instance: string, action: string) => { calls.push(['lifecycle', daemon, instance, action]); return { success: true, message: '启动请求已发送' } },
    gameCommand: async (daemon: string, instance: string, command: string, signal?: AbortSignal) => { calls.push(['gameCommand', daemon, instance, command, signal]) },
    outputLog: async (daemon: string, instance: string, signal?: AbortSignal) => { calls.push(['outputLog', daemon, instance, signal]); return 'fixture log' },
    readGameFile: async (daemon: string, instance: string, target: string) => { calls.push(['readGameFile', daemon, instance, target]); return 'level-name=world\n' },
    fileStatus: async (daemon: string, instance: string) => { calls.push(['fileStatus', daemon, instance]); return 0 },
    rootDirectories: async (daemon: string, instance: string) => { calls.push(['rootDirectories', daemon, instance]); return ['world'] },
    compressBackup: async (daemon: string, instance: string, archive: string, directories: string[], signal: AbortSignal) => { calls.push(['compressBackup', daemon, instance, archive, directories, signal]) },
  } as unknown as PanelClient
  const adapter = new McsManagerAdapter(7, panel)
  const abort = new AbortController()
  assert.deepEqual(await adapter.test(), { success: true, message: 'MCSManager 连接成功', daemon_count: 1 })
  assert.equal((await adapter.instances())[0]?.instance_id, 'server-a')
  assert.equal((await adapter.detail('daemon-a', 'server-a')).status, '3')
  assert.equal((await adapter.lifecycle('daemon-a', 'server-a', 'start')).success, true)
  await adapter.gameCommand('daemon-a', 'server-a', 'say hello', abort.signal)
  assert.equal(await adapter.outputLog('daemon-a', 'server-a', abort.signal), 'fixture log')
  assert.equal(await adapter.readGameFile('daemon-a', 'server-a', '/server.properties'), 'level-name=world\n')
  assert.equal(await adapter.fileStatus('daemon-a', 'server-a'), 0)
  assert.deepEqual(await adapter.rootDirectories('daemon-a', 'server-a'), ['world'])
  await adapter.compressBackup('daemon-a', 'server-a', '/archive.zip', ['world'], abort.signal)
  assert.deepEqual(calls.map(call => call[0]), ['test', 'instances', 'detail', 'lifecycle', 'gameCommand', 'outputLog', 'readGameFile', 'fileStatus', 'rootDirectories', 'compressBackup'])
  assert.equal(calls[4]?.[4], abort.signal)
  assert.equal(calls[9]?.[5], abort.signal)
})
