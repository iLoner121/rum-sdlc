import assert from 'node:assert/strict'
import test from 'node:test'
import { protocolVersion } from '@rumsdlc/sdk'

test('workspace resolves the read-only SDK', () => {
  assert.equal(protocolVersion, '4.1.2')
})
