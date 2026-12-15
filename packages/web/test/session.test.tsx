import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToString } from 'preact-render-to-string'
import { MemoryCache } from '@rumsdlc/sdk/github'
import { github, hash } from '../../sdk/test/github-fixture.js'
import { Connect, Repositories } from '../src/connection.js'
import { PagesSession, previewSource, projectRef, type SessionState } from '../src/session.js'
import { App } from '../src/app.js'
import { parseRoute, projectURL } from '../src/router.js'

test('remembering a login requires explicit consent and available storage', () => {
  const form = renderToString(<Connect onConnect={() => {}}/>)
  assert.match(form, /type="checkbox" name="remember"/)
  assert.doesNotMatch(form, /\bchecked\b/)
  assert.match(form, /记住此设备/)
  assert.match(form, /加密保存在此浏览器/)
  const limited = renderToString(<Connect canRemember={false} onConnect={() => {}}/>)
  assert.doesNotMatch(limited, /name="remember"/)
  assert.match(limited, /关闭页面后需重新连接/)
})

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

test('directory links open same-name projects independently of board selection', async () => {
  const {request, cache} = github()
  let state!: SessionState
  const session = new PagesSession('demo', next => { state = next }, cache, async (url, init) => {
    const response = await request(url, init)
    return String(url).endsWith('/blobs/' + hash(3))
      ? Response.json({...await response.json(), name: '示例计划'}) : response
  })
  await session.connect()
  const [first, second] = state.repositories.map(row => row.project!)
  const directory = () => renderToString(<Repositories state={state} session={session}/>)
  const html = directory()
  const links = Array.from(html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>示例计划/g), m => m[1].replaceAll('&amp;', '&'))
  assert.deepEqual(links, [first, second].map(p => projectURL({source: projectRef(p)})))
  assert.equal(html.match(/type="checkbox"/g)?.length, 2)
  for (const [label] of html.matchAll(/<label\b.*?<\/label>/gs)) assert.doesNotMatch(label, /<a\b/)
  const route = parseRoute(links[1])
  const source = previewSource(state, route)
  assert.ok(source)
  assert.deepEqual(source, projectRef(second))
  const preview = await session.client.load([source])
  assert.equal(preview.data[0].source.locator, second.locator)
  assert.match(renderToString(<App mode="pages" client={session.client} result={preview}
    initialHash={links[1]} onRefresh={() => {}}/>), /项目说明/)
  const beforeWatch = state
  assert.equal(beforeWatch.result, undefined)
  assert.deepEqual(beforeWatch.watched, [])
  assert.equal(await cache.get('github/7/watch'), undefined)

  await session.watch([first])
  assert.equal(previewSource(state, parseRoute(links[0])), undefined)
  assert.deepEqual(previewSource(state, route), source)
  assert.deepEqual(state.result?.data.map(p => p.source.locator), [first.locator])
  assert.match(directory(), /已关注/)
})

test('preview rejects unverified routes and removes access when a repository is revoked', async () => {
  const {request, cache, counters} = github()
  let state!: SessionState
  const session = new PagesSession('demo', next => { state = next }, cache, request)
  await session.connect()
  const source = projectRef(state.repositories[1].project!)
  const route = parseRoute(projectURL({source}, 'topics', {}, 'T1'))
  assert.deepEqual(previewSource(state, route), source)
  assert.equal(previewSource({...state, account: undefined}, route), undefined)
  for (const changes of [{origin: 'local' as const}, {projectId: 'P-other'}, {locator: 'org/unknown'}]) {
    const invalid = parseRoute(projectURL({source: {...source, ...changes}}))
    assert.equal(previewSource(state, invalid), undefined)
  }
  counters.status = 403
  const denied = await session.client.load([source])
  assert.equal(denied.coverage.failed, 1)
  assert.equal(previewSource(state, route), undefined)
  await session.discover()
  const html = renderToString(<Repositories state={state} session={session}/>)
  assert.match(html, /org\/RumSDLC_b/)
  assert.doesNotMatch(html, /href="[^"]*RumSDLC_b/)
  assert.equal(previewSource(state, route), undefined)
})

test('refresh retries discovery when only unrelated public repositories were visible', async () => {
  const {request, cache} = github()
  let state!: SessionState
  let publicOnly = true
  const session = new PagesSession('demo', next => { state = next }, cache, async (url, init) => {
    if (publicOnly && new URL(String(url)).pathname === '/user/repos') {
      return Response.json([{name: 'other', full_name: 'org/other', private: false}])
    }
    return request(url, init)
  })
  await session.connect()
  assert.equal(state.repositories.length, 0)
  assert.deepEqual(state.counts, { total: 1, private: 0 })
  const empty = renderToString(<Repositories state={state} session={session}/>)
  assert.match(empty, /未列出任何私有仓库/)
  assert.match(empty, /settings\/personal-access-tokens/)
  assert.doesNotMatch(empty, /org\/other/)
  publicOnly = false
  await session.refresh()
  assert.ok(state.repositories.some(row => row.project?.locator === 'org/RumSDLC_a'))
  assert.equal(state.watched.length, 0)
})

test('sign-in discovers alternatives after all saved repositories lose access', async () => {
  const {request, cache, counters} = github()
  let state!: SessionState
  const start = () => new PagesSession('demo', next => { state = next }, cache, request)
  const first = start()
  await first.connect()
  await first.add('org/RumSDLC_b')
  assert.equal(state.watched.length, 1)
  counters.status = 403
  await start().connect()
  assert.equal(state.watched.length, 0)
  assert.ok(state.repositories.some(row => row.project?.locator === 'org/RumSDLC_a'))
})

test('a forbidden repository list allows manual selection but a 401 ends the session', async () => {
  const {request, cache} = github()
  let state!: SessionState
  let status = 403
  const session = new PagesSession('demo', next => { state = next }, cache, async (url, init) =>
    new URL(String(url)).pathname === '/user/repos' ? new Response(null, {status}) : request(url, init))
  await session.connect()
  assert.equal(state.account?.login, 'test')
  assert.ok(state.error)
  assert.doesNotMatch(renderToString(<Repositories state={state} session={session}/>), /未列出任何私有仓库/)
  await session.add('org/RumSDLC_a')
  assert.equal(state.result?.coverage.fresh, 1)
  status = 401
  await session.discover()
  assert.equal(state.account, undefined)
  assert.equal(state.result, undefined)
  assert.equal(state.counts, undefined)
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
