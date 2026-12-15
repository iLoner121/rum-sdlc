import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { BrowserLogins } from '../src/remember.js'

const scope = 'https://example.org/board/'
const token = 'synthetic-read-only-credential'

// Inspect or corrupt the persisted representation independently of BrowserLogins.
type Stored = {key: CryptoKey; iv: Uint8Array; ciphertext: ArrayBuffer}
async function stored(factory: IDBFactory, edit?: (value: Stored) => unknown, destination = scope) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('rumsdlc-logins')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return new Promise<Stored>((resolve, reject) => {
    const tx = db.transaction('logins', 'readwrite')
    const store = tx.objectStore('logins')
    const request = store.get(scope)
    if (edit) request.onsuccess = () => store.put(edit(request.result), destination)
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error)
    db.close()
  })
}

test('remembered login survives reopening without plaintext or an exportable key', async () => {
  const factory = new IDBFactory()
  const first = new BrowserLogins(factory, scope)
  assert.equal(await first.read(), undefined)
  const login = await first.save(7, token)
  assert.deepEqual(Object.keys(login).sort(), ['id', 'version'])
  const record = await stored(factory)
  assert.deepEqual(Object.keys(record).sort(), ['ciphertext', 'id', 'iv', 'key', 'version'])
  assert.equal(record.key.extractable, false)
  assert.deepEqual(record.key.algorithm, {name: 'AES-GCM', length: 256})
  assert.equal(record.iv.byteLength, 12)
  assert.ok(!new TextDecoder().decode(record.ciphertext).includes(token))
  const next = new BrowserLogins(factory, scope)
  assert.equal(await next.isCurrent(login), true)
  assert.equal(await next.isCurrent({...login, id: 8}), false)
  assert.deepEqual(await next.read(), {...login, token})
  await next.forget(login)
  assert.equal(await first.isCurrent(login), false)
  assert.equal(await first.read(), undefined)
})

test('competing tabs cannot overwrite a saved login or remove a replacement', async () => {
  const factory = new IDBFactory()
  const a = new BrowserLogins(factory, scope)
  const b = new BrowserLogins(factory, scope)
  const old = await a.save(7, token)
  await assert.rejects(b.save(8, 'other'))
  assert.deepEqual(await b.read(), {...old, token})
  await b.forget(old)
  const next = await b.save(7, 'replacement')
  assert.equal(await a.isCurrent(old), false)
  await a.forget(old)
  assert.equal(await a.isCurrent(next), true)
  assert.deepEqual(await a.read(), {...next, token: 'replacement'})
})

test('login is bound to the Pages directory even on a shared origin', async () => {
  const factory = new IDBFactory()
  const a = new BrowserLogins(factory, scope)
  const other = 'https://example.org/other/'
  const b = new BrowserLogins(factory, other)
  const login = await a.save(7, token)
  assert.equal(await b.read(), undefined)
  assert.equal(await b.isCurrent(login), false)
  await stored(factory, record => record, other)
  await assert.rejects(b.read())
  assert.equal(await b.read(), undefined)
  assert.deepEqual(await a.read(), {...login, token})
})

test('blocked storage rejects operations instead of retaining an in-memory fallback', async () => {
  class Blocked extends IDBFactory {
    override open(): IDBOpenDBRequest { throw new DOMException('Storage disabled', 'SecurityError') }
  }
  const logins = new BrowserLogins(new Blocked(), scope)
  await assert.rejects(logins.read(), {name: 'SecurityError'})
  await assert.rejects(logins.save(7, token), {name: 'SecurityError'})
  await assert.rejects(logins.forget({id: 7, version: 'old'}), {name: 'SecurityError'})
})

test('invalid records and tampering fail closed and allow a fresh login', async () => {
  const factory = new IDBFactory()
  const logins = new BrowserLogins(factory, scope)
  for (const patch of [{id: 9}, {version: 'changed'}, {ciphertext: new ArrayBuffer(8)}, {key: null}, {version: {}}]) {
    await logins.save(7, token)
    await stored(factory, record => ({...record, ...patch}))
    await assert.rejects(logins.read(), /Cannot restore saved login/)
    assert.equal(await logins.read(), undefined)
  }
})
