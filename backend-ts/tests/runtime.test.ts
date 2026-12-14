import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  actionCapability,
  requireCapability,
  RuntimeError,
  supports,
  type RuntimeProvider,
} from '../src/runtime.js'

const provider: RuntimeProvider = {
  id: 'mcsmanager-main',
  kind: 'mcsmanager',
  displayName: 'MCSManager Panel',
  protocolVersion: 1,
  capabilities: ['instances.read', 'lifecycle.start', 'lifecycle.stop', 'console.command'],
}

test('capabilities are explicit and action mapping is stable', () => {
  assert.equal(supports(provider, 'lifecycle.start'), true)
  assert.equal(supports(provider, 'backup.restore'), false)
  assert.equal(actionCapability('start'), 'lifecycle.start')
  assert.equal(actionCapability('command'), 'console.command')
})

test('unsupported capability fails with a stable public error', () => {
  assert.throws(
    () => requireCapability(provider, 'backup.restore'),
    (failure: unknown) => {
      assert.ok(failure instanceof RuntimeError)
      assert.deepEqual(failure.info, {
        code: 'UNSUPPORTED',
        message: 'MCSManager Panel does not support backup.restore',
        retryable: false,
      })
      return true
    },
  )
})
