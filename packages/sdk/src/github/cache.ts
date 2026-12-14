import type { CacheAdapter } from '../index.js'

/** One structured clone per key. Prefix deletion and a concurrent write are serialized by IndexedDB. */
export class IndexedCache implements CacheAdapter {
  private db?: Promise<IDBDatabase>

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open() {
    return this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open('rumsdlc-readonly', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('cache')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  private async transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
    const db = await this.open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('cache', mode)
      tx.onabort = () => reject(tx.error)
      const request = run(tx.objectStore('cache'))
      tx.oncomplete = () => resolve(request.result)
    })
  }

  get<T>(key: string): Promise<T | undefined> {
    return this.transaction('readonly', store => store.get(key))
  }
  async set<T>(key: string, value: T) {
    await this.transaction('readwrite', store => store.put(value, key))
  }
  async clear(prefix: string) {
    const range = IDBKeyRange.bound(prefix, prefix + '\uffff')
    await this.transaction('readwrite', store => store.delete(range))
  }
}

export class MemoryCache implements CacheAdapter {
  private readonly entries = new Map<string, unknown>()
  async get<T>(key: string) { return this.entries.get(key) as T | undefined }
  async set<T>(key: string, value: T) { this.entries.set(key, value) }
  async clear(prefix: string) {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key)
  }
}
