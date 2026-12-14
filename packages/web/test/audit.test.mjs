import assert from 'node:assert/strict'
import test from 'node:test'
import { auditPages } from '../build.mjs'

test('Pages excludes local APIs, credentials, test data and private snapshots', () => {
  for (const value of ['github_' + 'pat_demo', 'ghp_' + 'x'.repeat(30), '/api/v1/device', '127.0.0.1',
    'P-' + 'a'.repeat(32), JSON.stringify({history: [{revision: 1}]})]) {
    assert.throws(() => auditPages(new Map([['file', value]]), []))
  }
  assert.throws(() => auditPages(new Map(), ['../sdk/src/local.ts']))
  assert.throws(() => auditPages(new Map(), ['../sdk/test/fixture.ts']))
  auditPages(new Map([['file', 'https://api.github.com/user']]), ['../sdk/src/github.ts'])
})
