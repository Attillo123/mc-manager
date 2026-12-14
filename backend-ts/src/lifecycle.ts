import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { NodesStore } from './nodes-store.js'
import { currentUser, HttpFailure, pathInteger, type AuthSettings, type UserStore } from './users.js'

export function registerLifecycle(app: FastifyInstance, store: NodesStore, users: UserStore, auth: AuthSettings) {
  const admin = async (request: FastifyRequest) => { if ((await currentUser(request, users, auth.secret)).role !== 'admin') throw new HttpFailure(403, '需要管理员权限') }
  for (const action of ['start', 'stop', 'restart', 'save'] as const) {
    app.post(`/api/v1/servers/:server_id/${action}`, { preHandler: admin }, request => store.lifecycle(pathInteger(request, 'server_id'), action))
  }
}
