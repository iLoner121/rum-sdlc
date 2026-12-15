import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { SnapshotBundle } from '@rumsdlc/sdk'
import { GitHubProvider, IndexedCache } from '@rumsdlc/sdk/github'
import { doc, github, hash, refs, state } from './github-fixture.js'

test('large raw snapshots, conditional refresh, per-blob changes and lazy documents', async t => {
  const { provider, paths, counters, client } = github()
  const start = performance.now()
  await provider.connect()
  const cold = await client.load(refs)
  const elapsed = performance.now() - start
  const calls = paths.length
  assert.deepEqual(cold.coverage, {total: 2, fresh: 2, stale: 0, failed: 0})
  assert.equal(calls, 11)
  assert.equal(cold.data[0].commitSha, hash(1))
  assert.notDeepEqual(cold.data[0].topic('T1')!.source, cold.data[1].topic('T1')!.source)
  assert.ok(counters.peak <= 3)
  assert.ok(!paths.some(path => path.includes('/contents') || path.includes('recursive')))
  const refresh = performance.now()
  let preview = 0
  const warm = await client.load(refs, data => { preview = data.coverage.stale })
  t.diagnostic(`2 × ${state.length} bytes (mock) cold ${calls} GET ${elapsed.toFixed(1)}ms, warm ${paths.length - calls} GET ${(performance.now() - refresh).toFixed(1)}ms`)
  assert.equal(preview, 2)
  assert.equal(warm.coverage.fresh, 2)
  assert.equal(paths.length - calls, 2)
  const data = warm.data[0]
  assert.equal(await client.document(data, doc), '# 标题')
  assert.equal(await client.document(data, doc), '# 标题')
  assert.equal(paths.length - calls, 4)
  await assert.rejects(provider.document(data, 'documents/../secret.md'))
  counters.commit = 8
  await provider.load(refs[0])
  assert.equal(paths.filter(p => p.endsWith(hash(4))).length, 2)
  await assert.rejects(provider.document(data, doc))
  counters.commit++
  counters.state = 10
  await provider.load(refs[0])
  assert.equal(paths.filter(p => p.endsWith(hash(10))).length, 1)
})

test('discovery counts visible and private repositories across pages without inspecting unrelated names', async () => {
  const {request, paths} = github()
  const provider = new GitHubProvider({
    getAccessToken: () => 'demo',
    fetch: async (url, init) => {
      const {pathname, searchParams} = new URL(String(url))
      if (pathname !== '/user/repos') return request(url, init)
      assert.equal(searchParams.get('visibility'), 'all')
      if (searchParams.get('page') === '1') {
        return Response.json(Array.from({length: 100}, (_, i) => ({
          name: 'other' + i, full_name: 'org/other' + i, private: i < 2,
        })))
      }
      assert.equal(searchParams.get('page'), '2')
      return Response.json([{name: 'RumSDLC_a', full_name: 'org/RumSDLC_a', private: true}])
    },
  })
  await provider.connect()
  const {counts, repositories} = await provider.discoverWithCounts()
  assert.deepEqual(counts, {total: 101, private: 3})
  assert.deepEqual(repositories.map(r => r.project?.locator), ['org/RumSDLC_a'])
  assert.ok(!paths.some(p => p.includes('/other')))
})

test('manual inspection distinguishes private repository visibility from content access', async () => {
  const repo = '/repos/org/rumsdlc_a'
  const stages = [
    [repo, '仓库信息'],
    [repo + '/commits', '默认分支的提交'],
    [repo + '/git/trees/' + hash(2), '文件树'],
    [repo + '/git/blobs/' + hash(3), '文件内容'],
  ] as const
  for (const [index, [failed, label]] of stages.entries()) {
    const { request } = github()
    const paths: string[] = []
    const provider = new GitHubProvider({
      getAccessToken: () => 'demo',
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname
        if (path !== '/user') paths.push(path)
        if (path === failed) return new Response('private details', {status: 404})
        return request(url, init)
      },
    })
    await provider.connect()
    const row = await provider.inspect('org/RumSDLC_a')
    assert.equal(row.status, 'unavailable')
    assert.match(row.error!, new RegExp('404.*' + label))
    assert.doesNotMatch(row.error!, /demo|private details|rumsdlc_a/i)
    assert.deepEqual(paths, stages.slice(0, index + 1).map(([path]) => path))
  }
})

test('discovery distinguishes missing, invalid and inaccessible manifests', async () => {
  const {provider, counters, paths} = github()
  await provider.connect()
  assert.equal((await provider.discover()).length, 2)
  assert.ok(!paths.some(path => /^\/repos\/org\/[^/]+$/.test(path)))
  const n = paths.length
  assert.equal((await provider.inspect('../owner/repo')).status, 'invalid')
  assert.equal(paths.length, n)
  counters.missing = true
  assert.equal((await provider.inspect('org/new')).status, 'missing')
  counters.missing = false
  counters.invalid = true
  assert.equal((await provider.inspect('org/new')).status, 'invalid')
  counters.status = 403
  assert.equal((await provider.inspect('org/new_b')).status, 'unavailable')
})

test('single-repo timeout preserves old data, no cache counts as failed, quota pauses requests', async () => {
  const {provider, client, counters, paths} = github()
  await provider.connect()
  counters.status = 408
  assert.deepEqual((await client.load(refs)).coverage, {total: 2, fresh: 1, failed: 1, stale: 0})
  counters.status = 200
  await client.load(refs)
  counters.status = 408
  assert.deepEqual((await client.load(refs)).coverage, {total: 2, fresh: 1, failed: 0, stale: 1})
  counters.status = 429
  await provider.load(refs[1])
  const n = paths.length
  assert.equal((await provider.load(refs[1])).status, 'stale-cache')
  assert.equal(paths.length, n)
})

test('IndexedDB account boundaries, revocation, logout and invalid sessions', async () => {
  const db = new IndexedCache()
  const {provider, client, counters, revoked} = github(db)
  const other = github(db, 8)
  await provider.connect()
  const projects = await provider.discover()
  await provider.watch(projects.map(p => p.project!))
  const first = await client.load(refs)
  await client.document(first.data[1], doc)
  const key = 'github/7/repo/org/rumsdlc_b/'
  assert.ok(await db.get<SnapshotBundle>(key + 'snapshot'))
  await other.provider.connect()
  assert.deepEqual(await other.provider.watchlist(), [])
  assert.equal(await other.provider.cached(refs[0]), undefined)
  await other.provider.load(refs[0])
  counters.status = 403
  assert.equal((await client.load(refs)).coverage.failed, 1)
  assert.equal(await db.get(key + 'snapshot'), undefined)
  assert.equal(await db.get(key + 'docs/' + hash(1) + '/' + doc), undefined)
  assert.equal((await provider.watchlist()).length, 1)
  assert.deepEqual(revoked, ['org/rumsdlc_b'])
  counters.status = 401
  await assert.rejects(provider.load(refs[1]))
  assert.equal(await db.get('github/7/watch'), undefined)
  assert.equal(await db.get('github/7/repo/org/rumsdlc_a/snapshot'), undefined)
  assert.ok(await db.get('github/8/repo/org/rumsdlc_a/snapshot'))
  const pending = assert.rejects(other.provider.load(refs[1]))
  await other.provider.logout()
  await pending
  assert.equal(await db.get('github/8/repo/org/rumsdlc_a/snapshot'), undefined)
  assert.equal(await db.get('github/8/repo/org/rumsdlc_b/snapshot'), undefined)
})

test('a permission failure takes precedence over a concurrent transient blob failure', async () => {
  const {request, cache} = github()
  const provider = new GitHubProvider({
    cache, getAccessToken: () => 'demo',
    fetch: async (url, init) => {
      if (String(url).endsWith(hash(4))) return new Response(null, {status: 500})
      if (String(url).endsWith(hash(5))) {
        await new Promise(resolve => setTimeout(resolve, 5))
        return new Response(null, {status: 403})
      }
      return request(url, init)
    },
  })
  await provider.connect()
  const row = await provider.inspect(refs[0].locator)
  await provider.watch([row.project!])
  await assert.rejects(provider.load(refs[0]), /权限/)
  assert.deepEqual(await provider.watchlist(), [])
})

test('a replaced repository cannot reuse cached state or managed documents', async () => {
  const {provider, counters, client} = github()
  await provider.connect()
  const ref = refs[0]
  const [project] = (await client.load([ref])).data
  assert.ok(await provider.cached(ref))
  await assert.rejects(provider.document(project, 'documents/.git/readme.md'))
  counters.commit++
  counters.missing = true
  assert.equal((await provider.inspect(ref.locator)).status, 'invalid')
  assert.equal(await provider.cached(ref), undefined)
  await assert.rejects(provider.document(project, doc))
})

test('bound project metadata must match the visible repository number', async () => {
  const {request} = github()
  const provider = new GitHubProvider({
    getAccessToken: () => 'demo',
    fetch: async (url, init) => {
      if (String(url).endsWith('/org/rumsdlc_a')) return Response.json({id: 123})
      const response = await request(url, init)
      if (!String(url).endsWith('/blobs/' + hash(5))) return response
      const config = await response.json()
      config.repositories.meta.id = 456
      return Response.json(config)
    },
  })
  await provider.connect()
  await assert.rejects(provider.load(refs[0]), /仓库编号/)
  assert.equal(await provider.cached(refs[0]), undefined)
})
