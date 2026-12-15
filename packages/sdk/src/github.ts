import { isDocumentPath, parseConfig, parseManifest } from './index.js'
import type { CacheAdapter, Manifest, ProjectSourceRef, ProjectView, RepositoryProvider, SnapshotBundle } from './index.js'
import { MemoryCache } from './github/cache.js'
import { GitHubError, GitHubTransport, type TransportOptions } from './github/http.js'

export { IndexedCache, MemoryCache } from './github/cache.js'
export { GitHubError } from './github/http.js'

export interface GitHubOptions extends TransportOptions {
  cache?: CacheAdapter
  /** Hide revoked data immediately. Wait for cleanup before reporting sign-out as complete. */
  onRevoked?: (repository?: string, cleanup?: Promise<void>) => void
  onCacheError?: () => void
}
export interface Account { id: number; login: string }
export interface RepositoryCounts { total: number; private: number }
export interface WatchedProject { locator: string; projectId: string; name: string }
export interface Repository {
  locator: string
  status: 'valid' | 'missing' | 'invalid' | 'unavailable'
  project?: WatchedProject
  error?: string
}
interface Head {
  commit: string
  etag?: string
  root: Record<string, string>
  manifest: Manifest
}
interface CachedProject extends Head {
  config: string
  state: string
  syncedAt: string
}

function repository(input: string) {
  const value = input.trim()
  if (!/^[\w-]+\/[\w.-]+$/.test(value) || /^\.{1,2}$/.test(value.split('/')[1])) {
    throw new GitHubError('invalid', '请按 owner/repo 格式填写仓库')
  }
  return value.toLowerCase()
}

function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) throw new GitHubError('invalid', 'Git 对象标识无效')
  return value
}

function entries(result: { truncated: boolean; tree: { type: string; mode: string; path: string; sha: string }[] }) {
  if (result.truncated || !Array.isArray(result.tree)) throw new GitHubError('invalid', 'Git 文件树不完整')
  const files: Record<string, string> = Object.create(null)
  for (const item of result.tree) {
    if (item.type === 'blob' && /^100(644|755)$/.test(item.mode)) files[item.path] = sha(item.sha)
    if (item.type === 'tree' && item.path === 'documents') files['documents/'] = sha(item.sha)
  }
  return files
}

const identityFile = '.rumsdlc-project.json'
const configFile = 'project-config.json'
const stateFile = 'state.json'
const unavailable = () => new GitHubError('auth', '请重新验证 GitHub 账号')
const message = (e: unknown) => e instanceof GitHubError ? e.message : '无法验证项目数据'

function sameIdentity(a: Manifest, b: Manifest) {
  return a.project_id === b.project_id && a.genesis === b.genesis
}

// A concurrent transient error must never hide an authorization failure.
async function snapshotFiles(config: Promise<string>, state: Promise<string>) {
  const results = await Promise.allSettled([config, state])
  if (results[0].status === 'fulfilled' && results[1].status === 'fulfilled') {
    return [results[0].value, results[1].value]
  }
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
  throw failures.find(e => e.kind === 'auth') ??
    failures.find(e => e.kind === 'denied' || e.kind === 'missing') ?? failures[0]
}

function bundle(data: CachedProject, error?: string): SnapshotBundle {
  return {
    manifest: data.manifest, config: data.config, state: data.state, commitSha: data.commit,
    syncedAt: data.syncedAt, status: error ? 'stale-cache' : 'fresh', error,
  }
}

/** One sign-in per provider. Only the caller decides how credentials are obtained. */
export class GitHubProvider implements RepositoryProvider {
  readonly origin = 'github' as const
  private readonly cache: CacheAdapter
  private readonly http: GitHubTransport
  private readonly repositoryIds = new Map<string, number>()
  private readonly loaded = new Set<string>()
  private readonly verified = new Map<string, Head>()
  private readonly generation = new Map<string, number>()
  private user?: Account
  private closed = false
  private token = ''
  private pendingWatch = Promise.resolve()

  constructor(private readonly options: GitHubOptions) {
    this.cache = options.cache ?? new MemoryCache()
    this.http = new GitHubTransport({ ...options, getAccessToken: () => this.token })
  }

  async connect(): Promise<Account> {
    if (this.closed || this.token) throw unavailable()
    const token = (await this.options.getAccessToken()).trim()
    if (this.closed || this.token) throw unavailable()
    this.token = token
    const identity: Account = await this.http.json('/user')
    if (this.closed || !Number.isSafeInteger(identity.id) || identity.id <= 0 || !identity.login) throw unavailable()
    this.user = { id: identity.id, login: identity.login }
    return { ...this.user }
  }

  private get prefix() {
    if (!this.user || this.closed) throw unavailable()
    return `github/${this.user.id}/`
  }

  private key(repo: string) { return this.prefix + 'repo/' + repo + '/' }

  private async read<T>(key: string) {
    try { return await this.cache.get<T>(key) }
    catch { this.options.onCacheError?.() }
  }

  private async save(key: string, value: unknown) {
    if (this.closed) throw unavailable()
    try { await this.cache.set(key, value) }
    catch { this.options.onCacheError?.() }
  }

  close() {
    this.closed = true
    this.token = ''
    this.http.close()
    this.repositoryIds.clear()
    this.loaded.clear()
    this.verified.clear()
  }

  static clearAccount(cache: CacheAdapter, id: number) {
    return cache.clear(`github/${id}/`)
  }

  async logout() {
    this.close()
    if (this.user) await GitHubProvider.clearAccount(this.cache, this.user.id)
  }

  async watchlist(): Promise<WatchedProject[]> {
    const items = await this.read<WatchedProject[]>(this.prefix + 'watch')
    return Array.isArray(items) ? items : []
  }

  async watch(items: WatchedProject[]) {
    const unique = new Map(items.map(item => [repository(item.locator), item]))
    await this.updateWatch(() => [...unique.values()])
  }

  private updateWatch(change: (items: WatchedProject[]) => WatchedProject[]) {
    const update = this.pendingWatch.then(async () => {
      const items = change(await this.watchlist())
      await this.save(this.prefix + 'watch', items)
    })
    this.pendingWatch = update.catch(() => {})
    return update
  }

  private async forget(repo: string) {
    this.generation.set(repo, (this.generation.get(repo) ?? 0) + 1)
    this.repositoryIds.delete(repo)
    this.loaded.delete(repo)
    this.verified.delete(repo)
    await this.cache.clear(this.key(repo))
    if (!this.closed) await this.updateWatch(list => list.filter(item => repository(item.locator) !== repo))
  }

  private async revoke(repo?: string) {
    if (this.closed) return
    const cleanup = repo ? this.forget(repo) : this.logout()
    const notify = async () => this.options.onRevoked?.(repo, cleanup)
    const results = await Promise.allSettled([cleanup, notify()])
    if (results.some(result => result.status === 'rejected')) {
      this.options.onCacheError?.()
      throw new GitHubError('invalid', '无法清理浏览器存储，请手动清除此站点数据')
    }
  }

  private async request<T>(repo: string | undefined, run: (check: () => void) => Promise<T>) {
    const current = repo && this.generation.get(repo)
    const check = () => {
      if (!this.user || this.closed || (repo && this.generation.get(repo) !== current)) throw unavailable()
    }
    try {
      check()
      const value = await run(check)
      check()
      return value
    } catch (e) {
      check()
      if (e instanceof GitHubError) {
        if (e.kind === 'auth') await this.revoke()
        else if (repo && (e.kind === 'denied' || e.kind === 'missing' ||
          e.kind === 'identity')) await this.revoke(repo)
      }
      throw e
    }
  }

  async discover(): Promise<Repository[]> {
    return (await this.discoverWithCounts()).repositories
  }

  async discoverWithCounts() {
    return this.request(undefined, async () => {
      const names = new Set<string>()
      const counts: RepositoryCounts = { total: 0, private: 0 }
      for (let page = 1; ; page++) {
        const rows: { full_name: string; name: string; id: number; private: boolean }[] =
          await this.http.json('/user/repos?visibility=all&per_page=100&page=' + page)
        for (const row of rows) {
          counts.total++
          if (row.private) counts.private++
          if (!row.name.startsWith('RumSDLC_')) continue
          names.add(row.full_name)
          if (Number.isSafeInteger(row.id)) this.repositoryIds.set(row.full_name.toLowerCase(), row.id)
        }
        if (rows.length < 100) break
      }
      const repositories = await Promise.all([...names].map(name => this.inspect(name)))
      return { repositories, counts }
    })
  }

  private async repositoryId(repo: string) {
    const id: number = this.repositoryIds.get(repo) ?? (await this.http.json('/repos/' + repo)).id
    if (!Number.isSafeInteger(id) || id <= 0) throw new GitHubError('invalid', 'GitHub 仓库编号无效')
    return id
  }

  async inspect(locator: string): Promise<Repository> {
    try {
      const repo = repository(locator)
      return await this.request(repo, async (check): Promise<Repository> => {
        // A manually entered repository may be absent from /user/repos.
        // Verify metadata separately from access to the default branch.
        const id = await this.repositoryId(repo)
        check()
        const previous = this.verified.get(repo)
        const head = await this.head(repo, previous)
        check()
        if (previous && (!head || !sameIdentity(previous.manifest, head.manifest))) {
          throw new GitHubError('identity', '项目身份已变化')
        }
        if (!head) return { locator, status: 'missing' }
        this.repositoryIds.set(repo, id)
        this.verified.set(repo, head)
        const { project_id: projectId, name } = head.manifest
        return { locator, status: 'valid', project: { locator, projectId, name: name || locator } }
      })
    } catch (e) {
      return { locator, status: e instanceof GitHubError && !['invalid','identity'].includes(e.kind) ? 'unavailable' : 'invalid', error: message(e) }
    }
  }

  // The Git Trees endpoint returns a tree SHA, not a commit. Pin the default branch first.
  private async head(repo: string, previous?: Head): Promise<Head | undefined> {
    const path = '/repos/' + repo
    const result = await this.http.get(path + '/commits?per_page=1', { etag: previous?.etag })
    if (result.unchanged && previous) {
      const { commit, root, manifest, etag } = previous
      return { commit, root, manifest, etag }
    }
    if (result.unchanged) throw unavailable()
    const [tip] = JSON.parse(result.text)
    const commit = sha(tip?.sha)
    if (previous?.commit === commit) return { commit, root: previous.root, manifest: previous.manifest, etag: result.etag }
    const root = entries(await this.http.json(path + '/git/trees/' + sha(tip.commit.tree.sha)))
    if (!root[identityFile]) return
    let manifest = previous?.manifest
    if (!manifest || previous?.root[identityFile] !== root[identityFile]) {
      const text = await this.http.blob(path + '/git/blobs/' + root[identityFile], 1024 * 1024)
      try { manifest = parseManifest(text) }
      catch { throw new GitHubError('identity', '仓库项目身份文件无效') }
    }
    return { commit, root, manifest, etag: result.etag }
  }

  private canReuse(repo: string, ref: ProjectSourceRef, data: CachedProject) {
    const current = this.verified.get(repo)
    return this.loaded.has(repo) && current && sameIdentity(current.manifest, data.manifest)
      && (!ref.projectId || ref.projectId === data.manifest.project_id)
  }

  async cached(ref: ProjectSourceRef) {
    const repo = repository(ref.locator)
    // A new credential (even for the same numeric account) must re-authorize each repository first.
    if (!this.verified.has(repo)) return
    const previous = await this.read<CachedProject>(this.key(repo) + 'snapshot')
    if (previous && !this.closed && this.canReuse(repo, ref, previous)) return bundle(previous, '正在检查最新提交')
  }

  async load(ref: ProjectSourceRef): Promise<SnapshotBundle> {
    const repo = repository(ref.locator)
    return this.request(repo, async check => {
      const prefix = this.key(repo)
      const previous = await this.read<CachedProject>(prefix + 'snapshot')
      try {
        const head = await this.head(repo, previous ?? this.verified.get(repo))
        check()
        if (!head || (ref.projectId && head.manifest.project_id !== ref.projectId) ||
          (previous && !sameIdentity(head.manifest, previous.manifest))) {
          throw new GitHubError('identity', '项目身份已变化，请重新确认仓库')
        }
        const file = async (path: string, field: 'state' | 'config') => {
          const id = sha(head.root[path])
          if (previous?.root[path] === id) return previous[field]
          return this.http.blob('/repos/' + repo + '/git/blobs/' + id)
        }
        const [config, state] = await snapshotFiles(file(configFile, 'config'), file(stateFile, 'state'))
        check()
        // Keep the same binding check as Go's ReadRemoteSnapshot. A manually
        // added or restored repository may not have appeared in discovery.
        const expected = parseConfig(config).repositories.meta.id
        if (expected !== undefined) {
          const actual = await this.repositoryId(repo)
          if (actual !== expected) throw new GitHubError('identity', '管理仓库编号与项目配置不一致')
          check()
          this.repositoryIds.set(repo, expected)
        }
        if (previous && previous.commit !== head.commit) await this.cache.clear(prefix + 'docs/')
        check()
        const data = { ...head, config, state, syncedAt: new Date().toISOString() }
        await this.save(prefix + 'snapshot', data)
        check()
        this.verified.set(repo, head)
        this.loaded.add(repo)
        return bundle(data)
      } catch (e) {
        if (previous && this.canReuse(repo, ref, previous) && e instanceof GitHubError && ['network', 'rate'].includes(e.kind)) {
          return bundle(previous, e.message)
        }
        throw e
      }
    })
  }

  async document(project: ProjectView, path: string) {
    if (!isDocumentPath(path)) {
      throw new GitHubError('invalid', '无效的受管文档路径')
    }
    const repo = repository(project.source.locator)
    return this.request(repo, async check => {
      const head = this.verified.get(repo)
      if (!head || head.commit !== project.commitSha || project.source.projectId !== head.manifest.project_id) {
        throw new GitHubError('invalid', '项目版本已变化，请刷新')
      }
      const tree = head.root['documents/']
      if (!tree) return null
      const prefix = this.key(repo) + 'docs/' + head.commit + '/'
      const key = prefix + path
      const cached = await this.read<string>(key)
      if (cached !== undefined) return cached
      let index = await this.read<Record<string, string>>(prefix + 'index')
      const git = '/repos/' + repo + '/git/'
      if (!index) {
        index = entries(await this.http.json(git + 'trees/' + tree + '?recursive=1'))
        check()
        await this.save(prefix + 'index', index)
      }
      const blob = index[path.slice('documents/'.length)]
      if (!blob) return null
      const text = await this.http.blob(git + 'blobs/' + sha(blob), 2 * 1024 * 1024)
      check()
      await this.save(key, text)
      return text
    })
  }
}
