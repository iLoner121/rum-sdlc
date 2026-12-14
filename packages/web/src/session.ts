import { RumClient, type CacheAdapter, type MultiSourceResult, type ProjectView } from '@rumsdlc/sdk'
import { GitHubError, GitHubProvider, type Account, type GitHubOptions, type Repository, type WatchedProject } from '@rumsdlc/sdk/github'

export interface SessionState {
  account?: Account
  repositories: Repository[]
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

const empty = (): SessionState => ({ repositories: [], watched: [] })

/** A session owns one credential and one UI generation. Logout invalidates every pending read. */
export class PagesSession {
  readonly client: RumClient
  private readonly source: GitHubProvider
  private state = empty()
  private closed = false
  private readonly revoked = new Map<string, number>()
  private generation = 0

  constructor(token: string, private readonly publish: (state: SessionState) => void,
              cache: CacheAdapter, request?: GitHubOptions['fetch']) {
    this.source = new GitHubProvider({
      getAccessToken: () => {
        const value = token
        token = ''
        return value
      },
      fetch: request, cache,
      onCacheError: () => this.update({ warning: '浏览器存储不可用，请在离开前手动清除此站点数据。' }),
      onRevoked: repo => {
        if (!repo) {
          this.update({ ...empty(), account: undefined, result: undefined, error: '凭据已失效，请重新连接。', loading: false })
          this.closed = true
          return
        }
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
    const fresh = data.filter(row => row.status === 'fresh').length
    return { data, sources, coverage: { total: sources.length, fresh, stale: data.length - fresh, failed: sources.length - data.length } }
  }

  private update(patch: Partial<SessionState>) {
    if (this.closed) return
    if (patch.repositories) patch.repositories = patch.repositories.filter(row =>
      !row.project || !this.revoked.has(row.locator.toLowerCase()))
    this.state = { ...this.state, ...patch }
    this.publish(this.state)
  }

  private async run(action: () => Promise<void>) {
    if (this.closed || this.state.loading) return
    this.update({ loading: true, error: undefined })
    try {
      await action()
    } catch (error) {
      this.update({ error: error instanceof GitHubError ? error.message : '无法读取项目，请核对权限与网络后重试。' })
    } finally {
      this.update({ loading: false })
    }
  }

  get needsSelection() { return !this.closed && this.state.account && !this.state.watched.length }

  connect() {
    return this.run(async () => {
      const account = await this.source.connect()
      const watched = await this.source.watchlist()
      this.update({ account, watched })
      if (watched.length) await this.load()
      else await this.scan()
    })
  }

  discover() { return this.run(() => this.scan()) }

  private async scan() {
    const started = this.generation
    const repositories = await this.source.discover()
    for (const row of repositories) {
      const key = row.locator.toLowerCase()
      if (row.project && (this.revoked.get(key) ?? 0) <= started) this.revoked.delete(key)
    }
    this.update({ repositories })
  }

  add(locator: string) {
    return this.run(async () => {
      const started = this.generation
      const row = await this.source.inspect(locator)
      if ((this.revoked.get(locator.toLowerCase()) ?? 0) > started) return
      if (!row.project) {
        this.update({ error: row.error ?? '没有找到有效的 RumSDLC 项目身份文件。' })
        return
      }
      this.revoked.delete(locator.toLowerCase())
      this.update({ repositories: [...this.state.repositories, row] })
      await this.select([...this.state.watched.filter(item => item.locator.toLowerCase() !== locator.toLowerCase()), row.project])
    })
  }

  refresh() { return this.run(() => this.load()) }
  watch(watched: WatchedProject[]) { return this.run(() => this.select(watched)) }

  private async select(watched: WatchedProject[]) {
    this.update({ watched, result: undefined })
    await this.source.watch(watched)
    await this.load()
  }

  private async load() {
    const refs = this.state.watched.map(({locator, projectId}) => ({origin: 'github' as const, locator, projectId}))
    const result = await this.client.load(refs, cached => this.update({ result: this.visible(cached) }))
    this.update({ result: this.visible(result) })
  }

  async logout() {
    this.closed = true
    await this.source.logout()
  }
}
