export const protocolVersion = '4.1.2'
export type Origin = 'github' | 'local' | 'memory'
export interface ProjectSourceRef {
  origin: Origin
  locator: string
  projectId?: string
}
export type Source = Required<ProjectSourceRef>
export interface EntityKey extends Source {
  entityType: string
  canonicalId: string
}

export interface SnapshotBundle {
  manifest: unknown
  config: unknown
  state: unknown
  commitSha?: string
  syncedAt?: string
  status?: 'fresh' | 'stale-cache'
  error?: string
}

export interface RepositoryProvider {
  readonly origin: Origin
  load(ref: ProjectSourceRef): Promise<SnapshotBundle>
  cached?(ref: ProjectSourceRef): Promise<SnapshotBundle | undefined>
  document(project: ProjectView, path: string): Promise<string | null>
}

export interface CacheAdapter {
  get<T>(key: string): Promise<T | undefined>
  set<T>(key: string, value: T): Promise<void>
  clear(prefix: string): Promise<void>
}

export interface SourceStatus {
  source: ProjectSourceRef
  status: 'fresh' | 'stale-cache' | 'failed'
  commitSha?: string
  revision?: number
  syncedAt?: string
  error?: string
}

export interface MultiSourceResult<T> {
  data: T
  sources: SourceStatus[]
  coverage: { total: number; fresh: number; stale: number; failed: number }
}

export interface Manifest {
  format: 'rumsdlc-project/1'
  project_id: string
  genesis: string
  name?: string
}

interface RepositoryBinding {
  path?: string
  description?: string
  role?: string
  extensions?: Record<string, unknown>
  url: string | null
}

interface SourceBinding extends RepositoryBinding {
  kind: 'git' | 'directory' | 'unspecified'
  topic_branches: Record<string, string>
  topic_reviews: Record<string, { url: string; target_branch: string }>
}

interface MetaBinding extends RepositoryBinding {
  id?: number
  branch?: string
  visibility: string
  auth: { mode: 'device' }
}

export interface ProjectConfig {
  format: 'rum-workspace/5' | 'rum-workspace/6'
  name: string
  rules_version: string
  repositories: {
    meta: MetaBinding
    code?: SourceBinding
    [id: string]: MetaBinding | SourceBinding | undefined
  }
}

export interface Change {
  path: string[]
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

export interface HistoryEvent {
  revision: number
  date: string
  action: string
  reason: string
  evidence: string | null
  decision: string | null
  changes: Change[]
}

export interface Relations {
  topic_id: string
  milestone_id: string | null
  line_id: string
  workset_id: string | null
  revision: number
}

export interface IterationResult {
  topic: string
  disposition: string
  note: string
  evidence: string
}

export interface Closure {
  outcome: string
  closed_on: string
  summary: string
  evidence: string
  memberships?: Relations
  results?: IterationResult[]
  delivery_record?: string | null
  verification?: string
  delivery_scope?: string
  integration_target?: string
  retention?: string | null
  successor?: string | null
  goal_acceptance?: string | null
  [field: string]: unknown
}

export interface Entity {
  id: string
  name: string
  project_id: string
  status: string
  created_on: string | null
  extensions: Record<string, Record<string, unknown>>
  closure: Closure | null
}

export interface Project extends Entity {
  pool_id: string
  default_line_id: string
}

export interface Line extends Entity {
  type: string
  target_line_id: string | null
}

export interface Milestone extends Entity {
  position: number
}

export interface Workset extends Entity {
  type: 'pool' | 'iteration'
  activation_revision: number | null
  proposed_topics: string[]
  initial_topics: string[]
  started_on: string | null
  last_reviewed_on: string | null
  legacy?: { imported_touched_topics?: string[] }
}

export interface Iteration extends Workset {
  type: 'iteration'
}

export type Priority = 'P0' | 'P1' | 'P2' | 'P3'

export interface Topic extends Entity {
  source: Source
  short_id: string
  type: string
  slug: string
  dependencies: string[]
  relations: Relations
  updatedAt: string
  updatedRevision: number
  priority?: Priority
  participation?: 'current' | 'removed' | 'completed-in-round'
  position?: number
  current_workset_id?: string | null
  disposition?: string
  note?: string
  evidence?: string
}

export interface Task extends Entity {
  topic_id: string
  short_id: string
  topic_short_id: string
  kind: string
  result: string | null
  destination: string | null
}

export interface TopicDetail {
  topic: Topic
  tasks: Task[]
  history: HistoryEvent[]
}

export type Scope = 'current' | 'scope' | 'history'
export interface IterationProgress {
  basis: 'draft-proposal' | 'derived-participation' | 'historical-results'
  scope: Scope
  rows: Topic[]
  counts: Record<string, number>
  total: number
  current_queue_count?: number
  closed_in_round_count?: number
  ever_selected_count?: number
}

export interface TopicFilter {
  query?: string
  status?: string
  priority?: string
  milestone_id?: string
  line_id?: string
  workset_id?: string
  sort?: 'updated' | 'priority' | 'number'
  offset?: number
  limit?: number
}

export interface ProjectView {
  source: Source
  project: Project
  revision: number
  manifest: Manifest
  config: ProjectConfig
  commitSha?: string
  syncedAt: string
  status: 'fresh' | 'stale-cache'
  milestones: Milestone[]
  iterations: Iteration[]
  pool: Workset
  lines: Line[]
  topics: Topic[]
  topic_counts: Record<string, number>
  topic(id: string): Topic | undefined
  detail(id: string): TopicDetail
  members(milestoneId: string): Topic[]
  iteration(id: string, scope?: Scope): IterationProgress
  poolTopics(): Topic[]
  key(entityType: string, canonicalId: string): EntityKey
}
