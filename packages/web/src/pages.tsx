import { render } from 'preact'
import { useState } from 'preact/hooks'
import { RumClient } from '@rumsdlc/sdk'
import { IndexedCache, MemoryCache } from '@rumsdlc/sdk/github'
import { App } from './app.js'
import { Connect, Repositories } from './connection.js'
import { PagesSession, type SessionState } from './session.js'
import './styles.css'
import './connection.css'

const offline = new RumClient([])
function browserCache() {
  try {
    // The property itself can throw when site storage is disabled.
    if (globalThis.indexedDB) return new IndexedCache()
  } catch { /* Use a session-only cache. */ }
  return new MemoryCache()
}
const cache = browserCache()

function Pages() {
  const [session, setSession] = useState<PagesSession>()
  const [state, update] = useState<SessionState>({ repositories: [], watched: [] })
  const connected = session && state.account
  function login(token: string) {
    const next = new PagesSession(token, update, cache)
    setSession(next)
    void next.connect().then(() => {
      if (next.needsSelection && (!location.hash || location.hash === '#/board')) location.hash = '/cloud'
    })
  }
  async function logout() {
    setSession(undefined)
    update({ repositories: [], watched: [], loading: true })
    location.hash = '/board'
    try {
      await session?.logout()
      update({ repositories: [], watched: [] })
    } catch {
      update({ repositories: [], watched: [], error: '清除缓存失败，请在浏览器中清除此站点数据。' })
    }
  }

  return <App mode="pages" key={connected?.id} client={session?.client ?? offline} result={state.result}
    loading={state.loading} error={state.error ?? state.warning} onRefresh={() => session?.refresh()}
    account={connected && <>
      <strong>@{connected.login}</strong>
      <button onClick={logout}>切换账号</button>
      <button onClick={logout}>退出并清空缓存</button>
    </>}
    sources={connected
      ? <Repositories session={session} state={state}/>
      : <Connect loading={state.loading} onConnect={login}/>}
  />
}

render(<Pages/>, document.getElementById('app')!)
