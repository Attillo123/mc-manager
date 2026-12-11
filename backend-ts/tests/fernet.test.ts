import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { decryptSecret, encryptSecret, fernetKey } from '../src/fernet.js'

test('Fernet fixed Python vector and Node tokens interoperate with explicit and legacy derived keys', () => {
  for (const explicit of [undefined, Buffer.alloc(32, 9).toString('base64url') + '=']) {
    const secret = 'isolated-fernet-fixture-secret'
    const key = fernetKey(secret, explicit)
    const vector = spawnSync(process.env.PYTHON || 'python', ['-c', 'import sys,base64,json; from cryptography.fernet import Fernet; d=json.load(sys.stdin); f=Fernet(base64.urlsafe_b64encode(bytes.fromhex(d["key"]))); print(f._encrypt_from_parts("fixture-节点-key".encode(), 1700000000, bytes(range(16))).decode())'], { input: JSON.stringify({ key: key.toString('hex') }), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    assert.equal(vector.status, 0)
    assert.equal(decryptSecret(vector.stdout.trim(), key), 'fixture-节点-key')
    const nodeToken = encryptSecret('fixture-节点-key', key)
    const python = spawnSync(process.env.PYTHON || 'python', ['-c', 'import sys,base64,json; from cryptography.fernet import Fernet; d=json.load(sys.stdin); print(Fernet(base64.urlsafe_b64encode(bytes.fromhex(d["key"]))).decrypt(d["token"].encode()).decode())'], { input: JSON.stringify({ key: key.toString('hex'), token: nodeToken }), encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } })
    assert.equal(python.status, 0)
    assert.equal(python.stdout.trim(), 'fixture-节点-key')
    assert.throws(() => decryptSecret(nodeToken, Buffer.alloc(32)))
    const tampered = Buffer.from(nodeToken, 'base64url'); tampered[30] ^= 1
    assert.throws(() => decryptSecret(tampered.toString('base64url'), key))
  }
})
