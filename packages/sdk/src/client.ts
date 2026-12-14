import { isDocumentPath } from './documents.js'
import type {
  MultiSourceResult, Origin, ProjectSourceRef, ProjectView, RepositoryProvider, SnapshotBundle, SourceStatus,
} from './model.js'
import { parseSnapshot } from './query.js'

type Result = MultiSourceResult<ProjectView[]>

/** Unfinished sources count towards the total, never as failures or empty projects. */
export function sourceCoverage(sources: SourceStatus[], total = sources.length) {
  const coverage = { total, fresh: 0, stale: 0, failed: 0 }
  for (const {status} of sources) coverage[status === 'stale-cache' ? 'stale' : status]++
  return coverage
}

export class RumClient {
  private readonly providers = new Map<Origin, RepositoryProvider>()

  constructor(providers: RepositoryProvider[]) {
    for (const provider of providers) {
      if (this.providers.has(provider.origin)) throw new Error('Duplicate provider: ' + provider.origin)
      this.providers.set(provider.origin, provider)
    }
  }

  private provider(ref: ProjectSourceRef) {
    const provider = this.providers.get(ref.origin)
    if (!provider) throw new Error('Missing provider: ' + ref.origin)
    return provider
  }

  async load(refs: ProjectSourceRef[], onCached?: (result: Result) => void): Promise<Result> {
    if (onCached) {
      const preview = await this.collect(refs, true)
      if (preview.data.length) onCached(preview)
    }
    return this.collect(refs, false)
  }

  private async collect(refs: ProjectSourceRef[], cached: boolean): Promise<Result> {
    const rows = await Promise.all(refs.map(async ref => {
      try {
        const provider = this.provider(ref)
        const bundle = cached ? await provider.cached?.(ref) : await provider.load(ref)
        if (!bundle) throw new Error('No cached snapshot')
        const project = await parseSnapshot(ref, cached ? { ...bundle, status: 'stale-cache' } : bundle)
        const { source, status, commitSha, syncedAt, revision } = project
        return { project, info: { source, status, commitSha, syncedAt, revision, error: bundle.error } }
      } catch (error) {
        const info: SourceStatus = {
          source: ref, status: 'failed', error: error instanceof Error ? error.message : 'Snapshot unavailable',
        }
        return { info }
      }
    }))
    const data = rows.flatMap(row => row.project ? [row.project] : [])
    const sources = rows.map(row => row.info)
    return { data, sources, coverage: sourceCoverage(sources) }
  }

  async document(project: ProjectView, path: string): Promise<string | null> {
    if (!isDocumentPath(path)) throw new Error('Invalid document path')
    return this.provider(project.source).document(project, path)
  }
}

type Fixture = SnapshotBundle & { documents?: Record<string, string> }

export class MemoryProvider implements RepositoryProvider {
  readonly origin = 'memory'
  constructor(private readonly bundles: Record<string, Fixture>) {}

  async load(ref: ProjectSourceRef): Promise<Fixture> {
    if (!Object.hasOwn(this.bundles, ref.locator)) throw new Error('Missing snapshot')
    return this.bundles[ref.locator]
  }

  async document(project: ProjectView, path: string): Promise<string | null> {
    return (await this.load(project.source)).documents?.[path] ?? null
  }
}
