export interface SavedLogin {
  id: number
  version: string
}

export interface LoginStore {
  read(): Promise<(SavedLogin & {token: string}) | undefined>
  save(id: number, token: string): Promise<SavedLogin>
  isCurrent(login: SavedLogin): Promise<boolean>
  forget(login: SavedLogin): Promise<void>
}

interface EncryptedLogin extends SavedLogin {
  key: CryptoKey
  iv: Uint8Array<ArrayBuffer>
  ciphertext: ArrayBuffer
}

const encoder = new TextEncoder()

// A non-exportable key prevents plaintext storage. Same-origin scripts can still use it.
export class BrowserLogins implements LoginStore {
  constructor(private readonly factory: IDBFactory, private readonly scope: string) {}

  private async transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open('rumsdlc-logins', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('logins')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('logins', mode)
        tx.onabort = () => reject(tx.error)
        const request = run(tx.objectStore('logins'))
        tx.oncomplete = () => resolve(request.result)
      })
    } finally {
      db.close()
    }
  }

  private params({id, version, iv}: Pick<EncryptedLogin, 'id' | 'version' | 'iv'>) {
    const additionalData = encoder.encode(JSON.stringify([this.scope, id, version]))
    return {name: 'AES-GCM', iv, additionalData}
  }

  async save(id: number, token: string): Promise<SavedLogin> {
    if (!Number.isSafeInteger(id) || id <= 0 || !token) throw new Error('Invalid login')
    const version = crypto.randomUUID()
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const key = await crypto.subtle.generateKey({name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt'])
    const ciphertext = await crypto.subtle.encrypt(this.params({id, version, iv}), key, encoder.encode(token))
    // A second tab must never silently replace an existing login.
    await this.transaction('readwrite', store => store.add({id, version, key, iv, ciphertext}, this.scope))
    return {id, version}
  }

  async isCurrent({id, version}: SavedLogin) {
    const record: EncryptedLogin | undefined = await this.transaction('readonly', store => store.get(this.scope))
    return record?.id === id && record.version === version
  }

  async read() {
    const cursor = await this.transaction('readonly', store => store.openCursor(this.scope))
    if (!cursor) return
    const record: EncryptedLogin = cursor.value
    try {
      const {id, version, key, ciphertext} = record
      if (!Number.isSafeInteger(id) || id <= 0 || typeof version !== 'string' || key.extractable !== false) {
        throw new Error('Invalid login')
      }
      const bytes = await crypto.subtle.decrypt(this.params(record), key, ciphertext)
      return {id, version, token: new TextDecoder().decode(bytes)}
    } catch {
      await this.remove(record?.version)
      throw new Error('Cannot restore saved login')
    }
  }

  private channel() {
    try { return new BroadcastChannel('rumsdlc-logout:' + this.scope) }
    catch { /* Visibility changes also trigger a version check. */ }
  }

  onForget(check: () => void) {
    const channel = this.channel()
    if (channel) channel.onmessage = check
    return () => channel?.close()
  }

  async forget({version}: SavedLogin) {
    await this.remove(version)
    // Send no credential or identity. Other tabs check their own version against IndexedDB.
    const channel = this.channel()
    channel?.postMessage(null)
    channel?.close()
  }

  private async remove(version: unknown) {
    // Compare and delete atomically so a stale tab cannot forget a newer login.
    await this.transaction('readwrite', store => {
      const request = store.openCursor(this.scope)
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor && (typeof cursor.value?.version !== 'string' || cursor.value.version === version)) cursor.delete()
      }
      return request
    })
  }
}
