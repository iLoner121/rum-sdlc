import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import test from 'node:test'
import type { CacheAdapter } from '@rumsdlc/sdk'
import { IndexedCache, MemoryCache } from '@rumsdlc/sdk/github'
import { github } from '../../sdk/test/github-fixture.js'
import { BrowserLogins, type LoginStore } from '../src/remember.js'
import { clearError, PagesSession, type SessionState } from '../src/session.js'

const logins = (factory = new IDBFactory()) => new BrowserLogins(factory, 'https://example.org/rum/')

async function connect(cache: CacheAdapter, request: typeof fetch, store?: LoginStore, token?: string) {
  const history: SessionState[] = []
  const session = new PagesSession(token, state => history.push(state), cache, request, store)
  await session.connect()
  return { session, history, current: () => history.at(-1)! }
}

test('a temporary login or an unverified token cannot trigger sign-in on reopen', async () => {
  const {cache, request, paths} = github()
  const store = logins()
  const temporary = await connect(cache, request, undefined, 'demo')
  assert.equal(temporary.current().account?.id, 7)
  assert.ok(!temporary.current().remembered)
  await connect(cache, async () => new Response(null, {status: 401}), store, 'invalid')
  assert.equal(await store.read(), undefined)
  paths.length = 0
  await connect(cache, request, store)
  assert.deepEqual(paths, [])
})

test('reopening revalidates the account, reloads watched projects and forgets them on logout', async () => {
  const factory = new IDBFactory()
  const {request, paths} = github()
  const first = await connect(new IndexedCache(factory), request, logins(factory), 'demo')
  assert.ok(first.current().remembered)
  await first.session.watch([first.current().repositories[0].project!])
  paths.length = 0
  const cache = new IndexedCache(factory)
  const next = await connect(cache, request, logins(factory))
  assert.equal(paths[0], '/user')
  assert.equal(next.current().account?.id, 7)
  assert.ok(next.current().remembered)
  assert.deepEqual(next.current().watched, first.current().watched)
  assert.equal(next.current().result?.coverage.fresh, 1)
  assert.doesNotMatch(JSON.stringify(next.history), /demo/)
  await next.session.logout()
  assert.equal(await logins(factory).read(), undefined)
  assert.equal(await cache.get('github/7/watch'), undefined)
})

test('a 401 on restore or a changed identity clears only the saved account before showing any data', async () => {
  for (const invalid of ['expired', 'mismatch']) {
    const store = logins()
    await store.save(7, 'demo')
    const cache = new MemoryCache()
    await cache.set('github/7/watch', ['old'])
    await cache.set('github/8/watch', ['other'])
    const reads: string[] = []
    const {request} = github(cache, 8)
    const result = await connect({
      get: key => { reads.push(key); return cache.get(key) },
      set: cache.set.bind(cache), clear: cache.clear.bind(cache),
    }, invalid === 'expired' ? async () => new Response(null, {status: 401}) : request, store)
    assert.ok(result.current().error)
    assert.ok(result.history.every(s => !s.account && !s.result && !s.watched.length))
    assert.deepEqual(reads, [])
    assert.equal(await store.read(), undefined)
    assert.equal(await cache.get('github/7/watch'), undefined)
    assert.deepEqual(await cache.get('github/8/watch'), ['other'])
  }
})

test('losing one repository keeps the login while a later 401 invalidates it', async () => {
  const store = logins()
  const {cache, counters, request} = github()
  const {session, current} = await connect(cache, request, store, 'demo')
  await session.watch(current().repositories.map(row => row.project!))
  counters.status = 403
  await session.refresh()
  assert.equal(current().watched.length, 1)
  assert.equal((await store.read())?.id, 7)
  counters.status = 401
  await session.discover()
  assert.equal(current().account, undefined)
  assert.equal(current().result, undefined)
  assert.ok(!current().remembered)
  assert.equal(await store.read(), undefined)
  assert.equal(await cache.get('github/7/watch'), undefined)
})

test('an offline restore can be retried or forgotten without exposing cached projects', async () => {
  const store = logins()
  const {cache, request} = github()
  const first = await connect(cache, request, store, 'demo')
  await first.session.watch([first.current().repositories[0].project!])
  const offline = () => connect(cache, async () => { throw new TypeError('offline') }, store)
  const failure = await offline()
  assert.ok(failure.current().error)
  assert.ok(failure.current().remembered)
  assert.ok(failure.history.every(s => !s.account && !s.result && !s.watched.length))
  const retry = await connect(cache, request, store)
  assert.equal(retry.current().result?.coverage.fresh, 1)
  const abandoned = await offline()
  await abandoned.session.logout()
  assert.equal(await store.read(), undefined)
  assert.equal(await cache.get('github/7/watch'), undefined)
})

test('blocked storage downgrades a verified sign-in to temporary access with a safe warning', async () => {
  const {cache, request} = github()
  const store = logins()
  store.save = async () => { throw new Error('sensitive detail') }
  const {current, history} = await connect(cache, request, store, 'demo')
  assert.equal(current().account?.id, 7)
  assert.ok(current().warning)
  assert.ok(!current().remembered)
  assert.doesNotMatch(JSON.stringify(history), /demo|sensitive detail/)
  assert.equal(await store.read(), undefined)
})

test('another tab forgetting a login during verification prevents the account from appearing', async () => {
  const factory = new IDBFactory()
  const other = logins(factory)
  const saved = await other.save(7, 'demo')
  const {cache, request, paths} = github()
  const {history} = await connect(cache, async (url, init) => {
    const response = await request(url, init)
    await other.forget(saved)
    return response
  }, logins(factory))
  assert.deepEqual(paths, ['/user'])
  assert.ok(history.every(s => !s.account && !s.result))
  assert.equal(await other.read(), undefined)
})

test('signing out notifies another visible tab and stops it from reloading projects', {timeout: 3000}, async () => {
  const factory = new IDBFactory()
  const {cache, request, paths} = github()
  const a = await connect(cache, request, logins(factory), 'demo')
  const store = logins(factory)
  const b = await connect(cache, request, store)
  let checked!: () => void
  const received = new Promise<void>(resolve => { checked = resolve })
  const unsubscribe = store.onForget(async () => {
    await b.session.checkLogin()
    checked()
  })
  try {
    await a.session.logout()
    await received
    assert.equal(b.current().account, undefined)
    assert.equal(b.current().repositories.length, 0)
    paths.length = 0
    await b.session.refresh()
    assert.deepEqual(paths, [])
  } finally { unsubscribe() }
})

test('a failed version check blocks restoration until the login can be verified', async () => {
  const {cache, request, paths} = github()
  const store = logins()
  await store.save(7, 'demo')
  store.isCurrent = async () => { throw new Error('storage disabled') }
  const {history, current} = await connect(cache, request, store)
  assert.deepEqual(paths, ['/user'])
  assert.ok(history.every(s => !s.account && !s.result))
  assert.ok(current().remembered && current().error)
  assert.ok(await store.read())
})

test('revocation reports partial cleanup and still attempts both deletions', async () => {
  for (const failure of ['credential', 'cache']) {
    const {cache, request, counters} = github()
    const store = logins()
    const {session, current} = await connect(cache, request, store, 'demo')
    await session.watch(current().repositories.map(row => row.project!))
    const fail = async () => { throw new Error('blocked') }
    if (failure === 'credential') store.forget = fail
    else cache.clear = fail
    counters.status = 401
    await session.refresh()
    assert.equal(current().account, undefined)
    assert.equal(current().result, undefined)
    assert.equal(current().error, clearError)
    assert.equal(!!await store.read(), failure === 'credential')
    assert.equal(!!await cache.get('github/7/watch'), failure === 'cache')
  }
})

test('logout during a pending save cannot leave a remembered login behind', {timeout: 3000}, async () => {
  const {cache, request} = github()
  const store = logins()
  const save = store.save.bind(store)
  let started!: () => void, release!: () => void
  const saving = new Promise<void>(resolve => { started = resolve })
  const pause = new Promise<void>(resolve => { release = resolve })
  store.save = async (id, token) => {
    started()
    await pause
    return save(id, token)
  }
  const history: SessionState[] = []
  const session = new PagesSession('demo', state => history.push(state), cache, request, store)
  const connecting = session.connect()
  await saving
  const exiting = session.logout()
  release()
  await Promise.all([connecting, exiting])
  assert.equal(await store.read(), undefined)
  assert.ok(history.every(s => !s.account && !s.result))
})
