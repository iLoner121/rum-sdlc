import { RumClient, sourceCoverage, type CacheAdapter, type MultiSourceResult, type ProjectView } from '@rumsdlc/sdk'
import { GitHubError, GitHubProvider, type Account, type GitHubOptions, type Repository, type RepositoryCounts, type WatchedProject } from '@rumsdlc/sdk/github'
import { locate, type Route } from './router.js'
import type { LoginStore, SavedLogin } from './remember.js'

export interface SessionState {
  account?: Account
  remembered?: boolean
  repositories: Repository[]
  counts?: RepositoryCounts
  watched: WatchedProject[]
  result?: MultiSourceResult<ProjectView[]>
  loading?: boolean
  error?: string
  warning?: string
}

export function choices({repositories, watched}: SessionState): Repository[] {
  const rows = new Map<string, Repository>()
  for (const project of watched) rows.set(project.locator.toLowerCase(), {locator: project.locator, status: 'valid', project})
  for (const row of repositories) rows.set(row.locator.toLowerCase(), row)
  return [...rows.values()]
}

export function projectRef({locator, projectId}: WatchedProject) {
  return {origin: 'github' as const, locator, projectId}
}

// Only verified directory entries can initiate a read. Never fetch an arbitrary URL fragment.
export function previewSource(state: SessionState, route: Route) {
  if (!route.locator || !state.account || locate(state.result?.data ?? [], route)) return
  const projects = choices(state).flatMap(row => row.project ? [{source: projectRef(row.project)}] : [])
  return locate(projects, route)?.source
}

const empty = (): SessionState => ({ repositories: [], watched: [] })
export const clearError = '未能完全清除登录或缓存，请在浏览器中清除此站点数据。'

/** A session owns one credential and one UI generation. Logout invalidates every pending read. */
export class PagesSession {
  readonly client: RumClient
  private readonly source: GitHubProvider
  private state = empty()
  private closed = false
  private readonly revoked = new Map<string, number>()
  private generation = 0
  private saved?: SavedLogin
  private signingIn?: Promise<Account | undefined>

  constructor(private token: string | undefined, private readonly publish: (state: SessionState) => void,
              private readonly cache: CacheAdapter, request?: GitHubOptions['fetch'],
              private readonly store?: LoginStore) {
    this.source = new GitHubProvider({
      getAccessToken: () => this.token ?? '',
      fetch: request, cache,
      onCacheError: () => this.update({ warning: '浏览器存储不可用，请在离开前手动清除此站点数据。' }),
      onRevoked: (repo, cleanup) => {
        if (!repo) return this.expire(cleanup)
        this.revoked.set(repo, ++this.generation)
        const watched = this.state.watched.some(item => item.locator.toLowerCase() === repo)
        this.update({
          repositories: this.state.repositories.filter(row => row.locator.toLowerCase() !== repo),
          watched: this.state.watched.filter(row => row.locator.toLowerCase() !== repo),
          result: this.state.result && this.visible(this.state.result),
          error: watched ? '仓库已不可见或身份发生变化，已停止展示其数据。' : this.state.error,
        })
      },
    })
    this.client = new RumClient([this.source])
  }

  // A document may lose access while another repository's snapshot is in flight.
  private visible(result: MultiSourceResult<ProjectView[]>) {
    if (!this.revoked.size) return result
    const denied = (locator: string) => this.revoked.has(locator.toLowerCase())
    const data = result.data.filter(project => !denied(project.source.locator))
    const sources = result.sources.map(row => denied(row.source.locator)
      ? { source: row.source, status: 'failed' as const, error: '仓库不可用' } : row)
    return { data, sources, coverage: sourceCoverage(sources, result.coverage.total) }
  }

  private update(patch: Partial<SessionState>) {
    if (this.closed) return
    if (patch.repositories) patch.repositories = patch.repositories.filter(row =>
      !row.project || !this.revoked.has(row.locator.toLowerCase()))
    this.state = { ...this.state, ...patch }
    this.publish(this.state)
  }

  private async run<T>(action: () => Promise<T>) {
    if (this.closed || this.state.loading) return
    this.update({ loading: true, error: undefined })
    try {
      return await action()
    } catch (error) {
      this.update({ error: error instanceof GitHubError ? error.message : '无法读取项目，请核对权限与网络后重试。' })
    } finally {
      this.update({ loading: false })
    }
  }

  get needsSelection() { return !this.closed && this.state.account && !this.state.watched.length }

  // Only the verified numeric account may read its watchlist or publish a snapshot.
  private async signIn() {
    if (this.token === undefined) {
      let login
      try { login = await this.store?.read() }
      catch {
        this.update({ warning: '无法恢复上次登录，请重新连接。若使用共享设备，请清除此站点数据。' })
        return
      }
      if (!login) return
      const {token, id, version} = login
      this.saved = {id, version}
      if (this.closed) return
      this.token = token
      this.update({ remembered: true })
    }
    try {
      const account = await this.source.connect()
      if (this.closed) return
      if (this.saved) {
        if (account.id !== this.saved.id) throw new GitHubError('auth', '登录账号已变化，请重新连接。')
        await this.checkLogin()
      } else if (this.store) {
        try {
          this.saved = await this.store.save(account.id, this.token)
          this.update({ remembered: true })
        } catch {
          this.update({ warning: '未能记住此设备，本次登录仅在当前页面有效。' })
        }
      }
      return account
    } catch (error) {
      this.source.close()
      if (!this.closed && this.saved && error instanceof GitHubError && error.kind === 'auth') {
        await this.expire(GitHubProvider.clearAccount(this.cache, this.saved.id), error.message)
        return
      }
      throw error
    } finally {
      this.token = undefined
    }
  }

  // Another tab can forget or replace the login while /user is in flight or this tab is hidden.
  async checkLogin() {
    if (this.closed || !this.saved || !this.store) return
    let error = '此设备的登录已更改，请刷新页面。'
    let retry = false
    try {
      if (await this.store.isCurrent(this.saved)) return
    } catch {
      error = '无法检查已保存的登录，请检查浏览器存储设置。'
      retry = true
    }
    if (this.closed) return
    this.closed = true
    this.source.close()
    this.publish({ ...empty(), error, remembered: retry })
  }

  private async forget(cleanup: Promise<void>) {
    const removed = this.saved && this.store?.forget(this.saved)
    const results = await Promise.allSettled([cleanup, removed])
    if (results.some(result => result.status === 'rejected')) throw new Error(clearError)
  }

  private async expire(cleanup = Promise.resolve(), message = '凭据已失效，请重新连接。') {
    this.closed = true
    this.publish({ ...empty(), loading: true })
    try { await this.forget(cleanup) }
    catch { message = clearError }
    this.publish({ ...empty(), error: message })
  }

  connect() {
    return this.run(async () => {
      this.signingIn = this.signIn()
      const account = await this.signingIn
      if (this.closed || !account) return
      const watched = await this.source.watchlist()
      this.update({ account, watched })
      if (!this.closed) await this.reload()
    })
  }

  discover() { return this.run(() => this.scan()) }

  private async scan() {
    const started = this.generation
    const { repositories, counts } = await this.source.discoverWithCounts()
    for (const row of repositories) {
      const key = row.locator.toLowerCase()
      if (row.project && (this.revoked.get(key) ?? 0) <= started) this.revoked.delete(key)
    }
    this.update({ repositories, counts })
  }

  add(locator: string) {
    return this.run(async () => {
      const started = this.generation
      const row = await this.source.inspect(locator)
      if (!row.project) {
        this.update({ error: row.error ?? '没有找到有效的 RumSDLC 项目身份文件。' })
        return
      }
      if ((this.revoked.get(locator.toLowerCase()) ?? 0) > started) return
      this.revoked.delete(locator.toLowerCase())
      this.update({ repositories: [...this.state.repositories, row] })
      await this.select([...this.state.watched.filter(item => item.locator.toLowerCase() !== locator.toLowerCase()), row.project])
      return this.state.watched.includes(row.project)
    })
  }

  refresh() { return this.run(() => this.reload()) }
  watch(watched: WatchedProject[]) { return this.run(() => this.select(watched)) }

  private async reload() {
    if (this.state.watched.length) await this.load()
    // Loading a saved selection can revoke its last remaining repository.
    if (!this.closed && !this.state.watched.length) await this.scan()
  }

  private async select(watched: WatchedProject[]) {
    this.update({ watched, result: undefined })
    await this.source.watch(watched)
    await this.load()
  }

  private async load() {
    const refs = this.state.watched.map(projectRef)
    const result = await this.client.load(refs, cached => this.update({ result: this.visible(cached) }))
    this.update({ result: this.visible(result) })
  }

  async logout() {
    this.closed = true
    this.source.close()
    // A pending save must finish before we delete its version.
    await this.signingIn?.catch(() => {})
    if (this.saved) await this.forget(GitHubProvider.clearAccount(this.cache, this.saved.id))
    else await this.source.logout()
  }
}
