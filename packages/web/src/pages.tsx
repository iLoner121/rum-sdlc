import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { RumClient, type Source } from '@rumsdlc/sdk'
import { IndexedCache, MemoryCache } from '@rumsdlc/sdk/github'
import { App } from './app.js'
import { Connect, Repositories } from './connection.js'
import { BrowserLogins } from './remember.js'
import { locate, parseRoute } from './router.js'
import { clearError, PagesSession, previewSource, type SessionState } from './session.js'
import { Notice } from './ui.js'
import './styles.css'
import './connection.css'

const offline = new RumClient([])
function browserStorage() {
  try {
    // The property itself can throw when site storage is disabled.
    if (globalThis.indexedDB) return {
      cache: new IndexedCache(),
      logins: globalThis.crypto?.subtle ? new BrowserLogins(indexedDB, new URL('.', location.href).href) : undefined,
    }
  } catch { /* Use a session-only cache. */ }
  return {cache: new MemoryCache(), logins: undefined}
}
const { cache, logins } = browserStorage()

// Transient reads belong to a single route. They never enter the watchlist or board totals.
function usePreview(session: PagesSession | undefined, source: Source | undefined) {
  const [snapshot, setSnapshot] = useState<{session: PagesSession; result: SessionState['result']}>()
  const [reload, setReload] = useState(0)
  const locator = source?.locator
  const projectId = source?.projectId
  useEffect(() => {
    setSnapshot(undefined)
    if (!session || !locator || !projectId) return
    let active = true
    void session.client.load([{origin: 'github', locator, projectId}]).then(result => {
      if (active) setSnapshot({session, result})
    })
    return () => { active = false }
  }, [session, locator, projectId, reload])
  const current = snapshot?.result?.sources[0]?.source
  return {
    result: snapshot && snapshot.session === session && current?.locator === locator &&
      current?.projectId === projectId ? snapshot.result : undefined,
    refresh: () => setReload(n => n + 1),
  }
}

function Pages() {
  const [session, setSession] = useState<PagesSession>()
  const [state, update] = useState<SessionState>({ repositories: [], watched: [], loading: !!logins })
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  useEffect(() => {
    const navigate = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  const connected = session && state.account
  const directory = route.page === 'cloud'
  const direct = !!connected && !!route.locator && !locate(state.result?.data ?? [], route)
  // Restored watchlists skip discovery on sign-in. Scan only when the directory is needed.
  const needsDirectory = !!connected && (directory || direct) && !state.counts && !state.loading && !state.error
  useEffect(() => {
    if (needsDirectory) void session?.discover()
  }, [needsDirectory, session])
  const source = direct && !state.loading && !needsDirectory ? previewSource(state, route) : undefined
  const preview = usePreview(session, source)
  const pending = state.loading || needsDirectory || (!!source && !preview.result)
  function login(token?: string, remember = token === undefined) {
    const next = new PagesSession(token, update, cache, undefined, remember ? logins : undefined)
    setSession(next)
    void next.connect().then(() => {
      if (next.needsSelection && (!location.hash || location.hash === '#/board')) location.hash = '/cloud'
    })
  }
  useEffect(() => {
    if (logins) login()
  }, [])
  useEffect(() => {
    if (!session || !state.remembered || !logins) return
    const unsubscribe = logins.onForget(() => void session.checkLogin())
    const check = () => { if (!document.hidden) void session.checkLogin() }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      unsubscribe()
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [session, state.remembered])
  async function logout() {
    setSession(undefined)
    update({ repositories: [], watched: [], loading: true })
    location.hash = '/board'
    try {
      await session?.logout()
      update({ repositories: [], watched: [] })
    } catch {
      update({ repositories: [], watched: [], error: clearError })
    }
  }

  function refresh() {
    if (source) preview.refresh()
    else if (directory || direct) void session?.discover()
    else void session?.refresh()
  }

  function sources() {
    if (!connected || !session) {
      if (state.loading) return null
      if (state.remembered) return <section class="card stack connect">
        <h2>暂时无法恢复登录</h2>
        <p>可以重试，也可以清除已保存的登录后切换账号。</p>
        <div class="row">
          <button class="primary" onClick={() => login()}>重新连接</button>
          <button onClick={logout}>忘记登录并清除缓存</button>
        </div>
      </section>
      return <Connect canRemember={!!logins} onConnect={login}/>
    }
    if (directory) return <Repositories session={session} state={state}/>
    if (pending) return null
    return <Notice>
      {direct ? '无法打开此项目。' : '看板暂无可读取的项目。'}
      <a href="#/cloud">浏览在线项目</a>
    </Notice>
  }

  return <App mode="pages" key={connected?.id} client={session?.client ?? offline}
    result={direct ? preview.result : state.result}
    loading={pending} error={state.error ?? state.warning} onRefresh={refresh}
    account={connected && <>
      <strong>@{connected.login}</strong>
      <button onClick={logout} title="退出会忘记登录并清除本账号的项目缓存">
        {state.remembered ? '退出并忘记登录' : '退出并清空缓存'}
      </button>
    </>}
    sources={sources()}
  />
}

render(<Pages/>, document.getElementById('app')!)
