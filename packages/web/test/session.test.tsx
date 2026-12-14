import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToString } from 'preact-render-to-string'
import { MemoryCache } from '@rumsdlc/sdk/github'
import { github } from '../../sdk/test/github-fixture.js'
import { Connect, Repositories } from '../src/connection.js'
import { PagesSession, type SessionState } from '../src/session.js'
import { App } from '../src/app.js'
import { projectURL } from '../src/router.js'

test('Pages sign-in, watch, multi-project board, refresh and revoked access', async () => {
  const {request, counters, paths, cache} = github()
  const login = renderToString(<Connect onConnect={() => {}}/>)
  assert.match(login, /type="password"/)
  assert.match(login, /Read-only/)
  const history: SessionState[] = []
  const session = new PagesSession('demo', state => history.push(state), cache, request)
  const current = () => history.at(-1)!
  await session.connect()
  assert.ok(session.needsSelection)
  const state = current()
  assert.equal(state.repositories.length, 2)
  assert.match(renderToString(<Repositories state={state} session={session}/>), /RumSDLC_a/)
  await session.watch(state.repositories.map(row => row.project!))
  const result = current().result!
  assert.equal(result.coverage.fresh, 2)
  const render = (hash: string) => renderToString(<App mode="pages" result={current().result}
    initialHash={hash} client={session.client} onRefresh={() => {}}/>)
  const board = render('#/board')
  for (const project of result.data) {
    assert.ok(board.includes(encodeURIComponent(project.source.locator)))
    assert.match(render(projectURL(project, 'topics', {}, 'T1')), /Query/)
  }
  const before = paths.length
  await session.refresh()
  assert.equal(paths.length - before, 2)
  assert.ok(history.some(state => state.result?.coverage.stale === 2))
  counters.status = 403
  await session.refresh()
  assert.equal(current().watched.length, 1)
  assert.match(render('#/board'), /已同步 1 \/ 2/)
  assert.equal(current().result!.data.length, 1)
  await session.logout()
  assert.equal(await cache.get('github/7/watch'), undefined)
})

test('manual repository input, persisted selection and invalid credentials', async () => {
  const cache = new MemoryCache()
  const {request, paths, counters} = github(cache)
  let state: SessionState = { repositories: [], watched: [] }
  const start = () => new PagesSession('demo', snapshot => { state = snapshot }, cache, request)
  const first = start()
  await first.connect()
  await first.add('bad/path/extra')
  assert.match(state.error!, /owner/)
  counters.status = 403
  await first.add('org/RumSDLC_b')
  assert.match(state.error!, /权限/)
  counters.status = 200
  await first.add('org/RumSDLC_b')
  assert.equal(state.watched.length, 1)
  const next = start()
  const mark = paths.length
  await next.connect()
  assert.ok(!paths.slice(mark).some(path => path.startsWith('/user/repos')))
  assert.equal(state.result?.coverage.fresh, 1)
  counters.status = 401
  await next.refresh()
  assert.equal(state.account, undefined)
  assert.equal(state.result, undefined)
  assert.equal(await cache.get('github/7/watch'), undefined)
})

test('late refresh cannot restore a project whose document access was revoked', async () => {
  const {request, cache} = github()
  function gate() {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return { promise, resolve }
  }
  const pause = gate()
  const release = gate()
  const history: SessionState[] = []
  let revoke = false
  const session = new PagesSession('demo', state => history.push(state), cache, async (url, init) => {
    if (revoke && String(url).includes('_a/') && String(url).includes('recursive')) {
      return new Response(null, {status: 403})
    }
    if (revoke && String(url).includes('_b/commits')) {
      pause.resolve()
      await release.promise
    }
    return request(url, init)
  })
  await session.connect()
  await session.watch(history.at(-1)!.repositories.map(row => row.project!))
  const project = history.at(-1)!.result!.data[0]
  revoke = true
  const refresh = session.refresh()
  await pause.promise
  await assert.rejects(session.client.document(project, 'documents/test.md'))
  release.resolve()
  await refresh
  const final = history.at(-1)!
  assert.equal(final.result!.data.length, 1)
  assert.equal(final.result!.data[0].source.locator, 'org/RumSDLC_b')
  assert.equal(final.result!.coverage.failed, 1)
})

test('rediscovery can reauthorize a revoked project without implicitly following it', async () => {
  const {request, cache, counters} = github()
  const history: SessionState[] = []
  const session = new PagesSession('demo', state => history.push(state), cache, request)
  const current = () => history.at(-1)!
  await session.connect()
  await session.watch(current().repositories.map(row => row.project!))
  counters.status = 403
  await session.refresh()
  assert.equal(current().watched.length, 1)
  counters.status = 200
  await session.discover()
  assert.equal(current().repositories.filter(row => row.project).length, 2)
  assert.equal(current().watched.length, 1)
  await session.watch(current().repositories.map(row => row.project!))
  assert.equal(current().result!.coverage.fresh, 2)
})
