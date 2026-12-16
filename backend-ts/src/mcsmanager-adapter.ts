import { PanelClient, type LifecycleAction, type RemoteDetail, type RemoteInstance } from './panel.js'
import type {
  RuntimeCapability,
  RuntimeProvider,
} from './runtime.js'

export const MCSMANAGER_CAPABILITIES = [
  'instances.read',
  'lifecycle.start',
  'lifecycle.stop',
  'lifecycle.restart',
  'lifecycle.save',
  'console.command',
  'logs.read',
  'players.read',
  'world.rules.read',
  'world.rules.write',
  'whitelist.read',
  'whitelist.write',
  'backup.create',
  'backup.read',
] as const satisfies readonly RuntimeCapability[]

export function mcsmanagerProvider(nodeId: number): RuntimeProvider {
  return {
    id: `mcsmanager-node-${nodeId}`,
    kind: 'mcsmanager',
    displayName: 'MCSManager Panel',
    protocolVersion: 1,
    capabilities: MCSMANAGER_CAPABILITIES,
  }
}

/**
 * Domain-facing façade for the existing Panel API client. This class preserves
 * every current method's inputs, output and error behavior while moving
 * provider-specific construction out of nodes-store.
 */
export class McsManagerAdapter {
  readonly provider: RuntimeProvider

  constructor(readonly nodeId: number, private readonly panel: PanelClient) {
    this.provider = mcsmanagerProvider(nodeId)
  }

  static connect(nodeId: number, base: string, key: string, fetchPanel: typeof fetch = fetch): McsManagerAdapter {
    return new McsManagerAdapter(nodeId, new PanelClient(base, key, fetchPanel))
  }

  test() { return this.panel.test() }
  instances(): Promise<RemoteInstance[]> { return this.panel.instances() }
  detail(daemon: string, instance: string): Promise<RemoteDetail> { return this.panel.detail(daemon, instance) }
  lifecycle(daemon: string, instance: string, action: LifecycleAction) { return this.panel.lifecycle(daemon, instance, action) }
  gameCommand(daemon: string, instance: string, command: string, signal?: AbortSignal) { return this.panel.gameCommand(daemon, instance, command, signal) }
  outputLog(daemon: string, instance: string, signal?: AbortSignal) { return this.panel.outputLog(daemon, instance, signal) }
  readGameFile(daemon: string, instance: string, target: '/server.properties' | '/whitelist.json', signal?: AbortSignal) { return this.panel.readGameFile(daemon, instance, target, signal) }
  fileStatus(daemon: string, instance: string) { return this.panel.fileStatus(daemon, instance) }
  rootDirectories(daemon: string, instance: string) { return this.panel.rootDirectories(daemon, instance) }
  compressBackup(daemon: string, instance: string, archive: string, directories: string[], signal: AbortSignal) { return this.panel.compressBackup(daemon, instance, archive, directories, signal) }
}
