import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HttpFailure } from './users.js'

function needsBody(request: FastifyRequest, nodes: boolean, commands:boolean) {
  const path = request.raw.url?.split('?')[0]
  return commands && request.method==='POST' && /^\/api\/v1\/servers\/[^/]+\/(?:tools\/(?:give|effect|teleport|fill)|players\/[^/]+\/message)$/.test(path||'')
    || nodes && (request.method === 'POST' && path === '/api/v1/nodes' || request.method === 'PATCH' && /^\/api\/v1\/nodes\/[^/]+$/.test(path || ''))
    || request.method === 'POST' && (path === '/api/v1/auth/login' || path === '/api/v1/users' || /^\/api\/v1\/users\/[^/]+\/reset-password$/.test(path || ''))
    || request.method === 'PATCH' && /^\/api\/v1\/users\/[^/]+$/.test(path || '')
}

export function installAuthParsing(app: FastifyInstance, nodes = false, commands=false) {
  app.removeContentTypeParser('application/json')
  const parser = (request: FastifyRequest, body: string, done: (error: Error | null, result?: unknown) => void) => {
    if (!needsBody(request, nodes,commands)) return done(null, body)
    if (!body.length) return done(null, undefined)
    try { done(null, JSON.parse(body)) } catch (failure) {
      const message = failure instanceof Error ? failure.message : ''
      const position = /position (\d+)/.exec(message)
      const lineColumn = /line (\d+) column (\d+)/.exec(message)
      let offset = position ? Number(position[1]) : body.length
      if (!position && lineColumn) offset = body.split('\n').slice(0, Number(lineColumn[1]) - 1).reduce((sum, line) => sum + line.length + 1, 0) + Number(lineColumn[2]) - 1
      const detail = [{ type: 'json_invalid', loc: ['body', [...body.slice(0, offset)].length], msg: 'JSON decode error' }]
      done(new HttpFailure(422, detail))
    }
  }
  app.addContentTypeParser('application/json', { parseAs: 'string' }, parser)
  app.addContentTypeParser(/^application\/[^;]+\+json(?:;|$)/, { parseAs: 'string' }, parser)
  // FastAPI treats an absent media type as JSON; other media types remain
  // bytes/text and fail model validation without reflecting the submitted input.
  app.addContentTypeParser('*', { parseAs: 'string' }, (request, body, done) => {
    if (!request.headers['content-type']) return parser(request, body as string, done)
    done(null, body)
  })
}
