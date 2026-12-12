import assert from 'node:assert/strict'
import { test } from 'node:test'
test('catalog proxy retains Python shared query routes and readonly options module', async () => {
  const base='http://127.0.0.1:8080'
  const login=await fetch(base+'/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'preview-admin',password:'preview-only-password'})})
  const headers={Cookie:login.headers.get('set-cookie').split(';')[0]}
  for(const [path,impl] of [['/api/v1/servers/1/tools/options','fastify-pilot'],['/api/v1/catalog/26.3/icons/missing.png','fastify-pilot'],['/api/v1/servers/1/players','fastapi-fixture'],['/api/v1/servers/1/gamerules','fastapi-fixture'],['/api/v1/servers/1/whitelist','fastapi-fixture'],['/api/v1/servers/1/tools/options/extra','fastapi-fixture']]) {
    const response=await fetch(base+path,{headers}); assert.equal(response.headers.get('x-api-implementation'),impl,path)
  }
})
