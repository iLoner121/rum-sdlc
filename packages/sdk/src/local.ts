import { isDocumentPath } from './documents.js'
import type { ProjectSourceRef, ProjectView, RepositoryProvider, SnapshotBundle, Source } from './model.js'

type Issue = { code: string; message: string }
type Account = { id: number; login: string }
type View<T> = { schema_version: string; read_at: string; data: T }
type Transport = (url: string, init: RequestInit) => Promise<Response>

export interface Device {
  version: string
  core_version: string
  account: Account | null
  readonly: boolean
}

export interface LocalProject {
  ref: Source
  project_id: string
  name: string
  local_available: boolean
  revision?: number
  path: string
  code_paths: string[]
  code_status: 'directory-available' | 'path-unavailable' | 'unconfigured'
  management_status: string
  sync_enabled: boolean
  last_sync: string | null
  error?: Issue
}

export interface Pairing {
  status: 'available' | 'not-imported' | 'identity-conflict' | 'path-unavailable'
  comparison?: 'same' | 'local-ahead' | 'remote-ahead' | 'diverged'
  revision?: number
  reason?: string
}

export interface RemoteProject {
  ref?: Source
  repository_id: number
  full_name: string
  display_name: string
  manifest_status: 'valid' | 'missing' | 'invalid' | 'unavailable'
  project_id: string | null
  genesis?: string
  branch: string
  private: boolean
  archived: boolean
  local: Pairing
  error?: Issue
}

export interface RemoteDiscovery {
  account: Account & { credential_source: string }
  rows: RemoteProject[]
}

class Loopback {
  constructor(private readonly request: Transport) {}

  async get<T>(route: string, query?: Record<string, string>): Promise<View<T>> {
    const url = '/api/v1/' + route + (query ? '?' + new URLSearchParams(query) : '')
    const response = await this.request(url, {
      mode: 'same-origin', redirect: 'error', credentials: 'omit', cache: 'no-store',
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error?.message ?? '本机只读服务请求失败')
    if (body.schema_version !== 'gui-view/1') throw new Error('本机只读服务版本不兼容')
    return body
  }

  async document(route: string, path: string, query: Record<string, string>) {
    if (!isDocumentPath(path)) throw new Error('Invalid document path')
    const { data } = await this.get<{ exists: boolean; content: string }>(route, { ...query, path })
    return data.exists ? data.content : null
  }
}

function localRoute(ref: ProjectSourceRef) {
  if (ref.origin !== 'local' || !/^P-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(ref.locator)
    || (ref.projectId && ref.projectId !== ref.locator)) throw new Error('本地项目身份无效')
  return 'projects/' + ref.locator
}

/** Local reads never initiate discovery or require a GitHub login. */
export class LocalProvider implements RepositoryProvider {
  readonly origin = 'local'
  readonly remote: DeviceGitHubProvider
  private readonly api: Loopback

  constructor(request: Transport = (url, init) => fetch(url, init)) {
    this.api = new Loopback(request)
    this.remote = new DeviceGitHubProvider(this.api)
  }

  async device(): Promise<Device> {
    return (await this.api.get<Device>('device')).data
  }

  async discover(): Promise<LocalProject[]> {
    const { data } = await this.api.get<{ rows: LocalProject[] }>('projects')
    return data.rows.map(row => ({
      ...row,
      ref: { origin: this.origin, locator: row.project_id, projectId: row.project_id },
    }))
  }

  async load(ref: ProjectSourceRef): Promise<SnapshotBundle> {
    const { data, read_at } = await this.api.get<SnapshotBundle>(localRoute(ref) + '/snapshot')
    return { ...data, syncedAt: read_at }
  }

  document(project: ProjectView, path: string) {
    return this.api.document(localRoute(project.source) + '/document', path, { revision: String(project.revision) })
  }
}

interface Target {
  identity: Record<string, string>
  commit?: string
  local: Pairing
}

/** Only the Go host resolves credentials. Retain identities, never tokens or snapshots. */
class DeviceGitHubProvider implements RepositoryProvider {
  readonly origin = 'github'
  private targets = new Map<string, Target>()
  constructor(private readonly api: Loopback) {}

  async discover(): Promise<RemoteDiscovery> {
    const targets = this.targets = new Map<string, Target>()
    const { data } = await this.api.get<RemoteDiscovery>('remote-projects')
    if (targets !== this.targets) throw new Error('请使用最新的发现结果')
    for (const row of data.rows) {
      if (row.manifest_status !== 'valid' || !row.project_id || !row.genesis) continue
      row.ref = { origin: this.origin, locator: row.full_name, projectId: row.project_id }
      targets.set(row.full_name, {
        local: row.local,
        identity: {
          repo: row.full_name, repo_id: String(row.repository_id), account_id: String(data.account.id),
          project_id: row.project_id, genesis: row.genesis,
        },
      })
    }
    return data
  }

  private target(ref: ProjectSourceRef) {
    const target = this.targets.get(ref.locator)
    if (!target || ref.origin !== this.origin || ref.projectId !== target.identity.project_id) {
      throw new Error('请先使用本机账号发现这个项目')
    }
    return target
  }

  async load(ref: ProjectSourceRef): Promise<SnapshotBundle> {
    // Replacing the target invalidates earlier in-flight loads and document reads.
    const target: Target = { ...this.target(ref), commit: undefined }
    this.targets.set(ref.locator, target)
    const { data, read_at } = await this.api.get<SnapshotBundle & { local: Pairing }>(
      'remote-projects/snapshot', target.identity,
    )
    if (target !== this.target(ref)) throw new Error('账号或项目已变更')
    target.commit = data.commitSha
    target.local = data.local
    return { ...data, syncedAt: read_at }
  }

  pairing(project: ProjectView): Pairing {
    const target = this.targets.get(project.source.locator)
    if (!target?.commit || target.commit !== project.commitSha || target.identity.genesis !== project.manifest.genesis) {
      return { status: 'identity-conflict', reason: '请刷新项目版本' }
    }
    return target.local
  }

  async document(project: ProjectView, path: string) {
    const target = this.target(project.source)
    if (!project.commitSha || project.commitSha !== target.commit || target.identity.genesis !== project.manifest.genesis) {
      throw new Error('项目版本已变化，请刷新')
    }
    const text = await this.api.document('remote-projects/document', path, {
      ...target.identity, commit: project.commitSha,
    })
    if (target !== this.target(project.source)) throw new Error('账号或项目已变更')
    return text
  }
}
