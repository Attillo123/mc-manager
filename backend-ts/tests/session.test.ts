import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { hashPassword, signSession, verifyPassword, verifySession } from '../src/session.js'

const secret = 'isolated-fixture-secret-key-32-characters'
const fixture = '$argon2id$v=19$m=65536,t=3,p=4$MDEyMzQ1Njc4OWFiY2RlZg$if21YWBEVMRoQJCdqml9NDOSDQ3EXpAxgx6qPT27Rag'
const python = process.env.PYTHON || 'python'
function pythonEval(code: string, ...args: string[]) {
  return execFileSync(python, ['-c', code, ...args], { encoding: 'utf8' }).trim()
}

test('Python Argon2id fixed vector verifies in Node, and Node hashes verify in Python', async () => {
  assert.equal(await verifyPassword('fixture-password', fixture), true)
  assert.equal(await verifyPassword('wrong-password', fixture), false)
  const hash = await hashPassword('fixture-password')
  assert.match(hash, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/)
  assert.equal(pythonEval('from pwdlib import PasswordHash; import sys; print(PasswordHash.recommended().verify(sys.argv[1], sys.argv[2]))', 'fixture-password', hash), 'True')
})

test('Python and Node accept each other’s HS256 sessions and reject expiration', async () => {
  const expires = Math.floor(Date.now() / 1000) + 300
  const token = pythonEval('import jwt, sys; print(jwt.encode({"sub":"fixture-user","exp":int(sys.argv[2])},sys.argv[1],algorithm="HS256"))', secret, String(expires))
  assert.equal(await verifySession(token, secret), 'fixture-user')
  const nodeToken = await signSession('fixture-user', secret, expires)
  assert.equal(pythonEval('import jwt, sys; print(jwt.decode(sys.argv[1],sys.argv[2],algorithms=["HS256"])["sub"])', nodeToken, secret), 'fixture-user')
  await assert.rejects(verifySession(await signSession('fixture-user', secret, 1), secret))
  await assert.rejects(verifySession(nodeToken, 'wrong-fixture-secret'))
})
