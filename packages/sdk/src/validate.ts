import { protocolVersion } from './model.js'
import type {
  Entity, HistoryEvent, Line, Manifest, Milestone, Project, ProjectConfig, Task, Topic, Workset,
} from './model.js'

type Row = Record<string, unknown>
interface Membership { parent_id: string; position: number }
export interface State {
  project: Project
  milestones: Record<string, Milestone>
  worksets: Record<string, Workset>
  lines: Record<string, Line>
  topics: Record<string, Entity & Pick<Topic, 'type' | 'slug' | 'dependencies'>>
  tasks: Record<string, Omit<Task, 'short_id'>>
  relations: Record<'line' | 'milestone' | 'workset', Record<string, Membership>>
  revision: number
  history: HistoryEvent[]
}

function requireValid(value: unknown, label: string): asserts value {
  if (!value) throw new Error('Invalid ' + label)
}

function object(value: unknown): Row {
  requireValid(value && typeof value === 'object' && !Array.isArray(value), 'object')
  return value as Row
}

const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const index = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const optionalText = (value: unknown) => value === null || text(value)
const date = (value: unknown) => text(value) && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !value.startsWith('0000') && !isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)

// JSON.parse keeps only the last duplicate key. Compare the number of parsed
// fields with the number of ':' tokens outside strings, including nested data.
function decode(input: unknown): Row {
  if (typeof input !== 'string') return object(input)
  let value: unknown
  try {
    value = JSON.parse(input)
  } catch {
    throw new Error('Invalid JSON') // Do not expose snippets of private data.
  }
  let keys = 0, quoted = false
  for (let i = 0; i < input.length; i++) {
    if (input[i] === '"') quoted = !quoted
    else if (quoted && input[i] === '\\') i++
    else if (!quoted && input[i] === ':') keys++
  }
  function consume(item: unknown): void {
    if (Array.isArray(item)) item.forEach(consume)
    else if (item && typeof item === 'object') {
      for (const field of Object.values(item)) {
        keys--
        consume(field)
      }
    } else if (typeof item === 'number') {
      requireValid(Number.isFinite(item) && Math.abs(item) <= Number.MAX_SAFE_INTEGER, 'JSON number range')
    }
  }
  consume(value)
  requireValid(keys === 0, 'JSON: duplicate key')
  return object(value)
}

export function parseManifest(input: unknown): Manifest {
  const value = decode(input)
  const { format, project_id, genesis, name } = value
  requireValid(format === 'rumsdlc-project/1' && text(project_id) && /^P-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(project_id)
    && text(genesis) && /^[0-9a-f]{64}$/.test(genesis) && (name === undefined || text(name))
    && Object.keys(value).length === (name === undefined ? 3 : 4), 'manifest')
  return { format, project_id, genesis, ...(name && { name }) }
}

// Migrate only in memory, as app.ValidateConfig does when reading older bindings.
export function parseConfig(input: unknown): ProjectConfig {
  const config = decode(input)
  requireValid(text(config.format) && /^rum-workspace\/[1-6]$/.test(config.format)
    && text(config.name) && text(config.rules_version), 'workspace configuration')
  const version = Number(config.format.at(-1))
  const repositories = version === 1 ? {
    meta: { url: null, auth: { mode: 'device' }, visibility: 'private' },
    code: { url: config.code_repository ?? null },
  } : object(config.repositories)
  requireValid((version === 1 || Object.keys(config).length === 4)
    && (version === 6 || (Object.keys(repositories).length === 2 && Object.hasOwn(repositories, 'code'))), 'repository roles')
  const fields = version === 6 ? ['role', 'path', 'description', 'extensions'] : []
  const paths = new Set<string>()
  if (version === 6) {
    const metaPath = object(repositories.meta).path
    requireValid(text(metaPath), 'meta path')
    const base = metaPath.replace(/^\.\//, '').toLowerCase()
    const prefix = base === '.' ? '' : base + '/'
    const reserved = new Set(['.agents', '.rum-context.json', '.rum-agent-files.json', '.rum-agent-update.json',
      '.rum-gitconfig', 'agents.md', 'rum.py', '.workflow.lock'])
    const management = new Set(['state.json', '.rumsdlc-project.json', 'project-config.json', 'agents.md', 'workflow.md',
      'readme.md', 'documents', 'custom', 'workflow', 'profiles', 'templates', 'rules', 'assets', 'references', '.workflow.lock'])
    for (const [id, value] of Object.entries(repositories)) {
      const repo = object(value)
      requireValid(/^[a-z0-9][a-z0-9_.-]*$/i.test(id) && text(repo.role) && text(repo.description)
        && (id === 'meta') === (repo.role === 'meta') && text(repo.path), 'repository declaration')
      if ('extensions' in repo) object(repo.extensions)
      const path = repo.path.replace(/^\.\//, '').toLowerCase()
      requireValid(!paths.has(path) && (path === '.' || path.split('/').every(part =>
        part && part !== '.git' && !/[. ]$/.test(part) && !/[\\:*?<>|"\x00\r\n]/.test(part))), 'repository path')
      requireValid(!reserved.has(path.split('/')[0]) && (id === 'meta' || !path.startsWith(prefix)
        || !management.has(path.slice(prefix.length).split('/')[0])), 'reserved repository path')
      paths.add(path)
    }
  }
  const meta: Row = { ...(version === 6 ? { url: null, visibility: 'private', auth: { mode: 'device' } } : {}),
    ...object(repositories.meta) }
  requireValid(object(meta.auth).mode === 'device' && (meta.visibility === 'public' || meta.visibility === 'private')
    && Object.keys(object(meta.auth)).length === 1
    && Object.keys(meta).every(key => ['url', 'id', 'auth', 'branch', 'visibility', ...fields].includes(key))
    && (meta.url === null || (text(meta.url) && /^https:\/\/github\.com\/[^?#\s]+$/.test(meta.url)))
    && (meta.id === undefined || (index(meta.id) && meta.id > 0))
    && (meta.branch === undefined || (text(meta.branch) && !meta.branch.startsWith('-'))), 'meta binding')
  const https = /^https:\/\/[^@/?#\s]+(?:\/[^?#\s]*)?$/
  const ssh = /^(?:ssh:\/\/(?:[^@:/\s]+@)?[^@/?#\s]+\/[^?#\s]+|[^@/:\s]+@[^/:\s]+:.+)$/
  const parsed: Row = { meta }
  for (const [key, repo] of Object.entries(repositories)) {
    if (key === 'meta') continue
    const code: Row = { ...(version === 6 ? { url: null, kind: 'git', topic_branches: {}, topic_reviews: {} } : {}), ...object(repo) }
    if (version <= 2) delete code.auth
    if (version <= 3) {
      code.kind = code.url ? 'git' : 'unspecified'
      code.topic_branches = {}
    }
    if (version <= 4) code.topic_reviews = {}
    requireValid((code.url === null || (text(code.url) && (https.test(code.url) || ssh.test(code.url))))
      && text(code.kind) && ['git', 'directory', 'unspecified'].includes(code.kind)
      && Object.keys(code).every(key => ['kind', 'url', 'topic_branches', 'topic_reviews', ...fields].includes(key)), 'code binding')
    for (const [id, branch] of Object.entries(object(code.topic_branches))) {
      requireValid(topicId.test(id) && text(branch), 'topic branch')
    }
    for (const [id, value] of Object.entries(object(code.topic_reviews))) {
      const review = object(value)
      requireValid(topicId.test(id) && text(review.url) && https.test(review.url) && text(review.target_branch), 'topic review')
    }
    parsed[key] = code
  }
  return { format: version === 6 ? 'rum-workspace/6' : 'rum-workspace/5', name: config.name, rules_version: config.rules_version,
    repositories: parsed as ProjectConfig['repositories'] }
}

const topicId = /^T-\d{8}-[0-9a-f]{8}$/
const rules = {
  project: [/^P-[a-z0-9-]+$/, 'active closed'],
  milestones: [/^M(?:0|[1-9]\d*)$/, 'planned active closed'],
  worksets: [/^(?:POOL|ITER-(?:00[1-9]|0[1-9]\d|[1-9]\d{2,}))$/, 'draft active closed'],
  lines: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'active paused integrating closed'],
  topics: [topicId, 'planned active review ready paused blocked closed'],
  tasks: [/^T-\d{8}-[0-9a-f]{8}\/t\d{3,}$/, 'planned active blocked deferred done cancelled'],
} as const
export const statuses = rules.topics[1].split(' ')
export const dispositions = ['completed', 'cancelled', 'superseded', 'carry-forward', 'backlog']

function checkEntities(data: Row, pid: string) {
  for (const [table, [pattern, choices]] of Object.entries(rules)) {
    const rows = table === 'project' ? { [pid]: data.project } : object(data[table])
    for (const [id, value] of Object.entries(rows)) {
      const row = object(value)
      requireValid(pattern.test(id) && row.id === id && row.project_id === pid && row.version === protocolVersion &&
        text(row.name) && text(row.status) && choices.split(' ').includes(row.status)
        && (date(row.created_on) || (row.created_on === null && row.legacy)), table)
      Object.values(object(row.extensions)).forEach(object)
      if (row.status === 'closed') {
        const closure = object(row.closure)
        requireValid(text(closure.summary) && text(closure.outcome) && text(closure.evidence) && date(closure.closed_on), 'closure')
        if (table === 'topics') {
          const membership = object(closure.memberships)
          requireValid(index(membership.revision) && membership.topic_id === id, 'closure memberships')
        }
      } else requireValid(row.closure === null, 'closure')
    }
  }
}

function checkRelations(state: State) {
  const { project, worksets, lines, milestones, topics, relations, tasks } = state
  requireValid(project.pool_id === 'POOL' && worksets.POOL?.type === 'pool' && worksets.POOL.status === 'active'
    && lines[project.default_line_id]?.type === 'mainline', 'project defaults')
  const hasTopic = (id: unknown) => text(id) && Object.hasOwn(topics, id)
  const list = (ids: unknown) => Array.isArray(ids) && ids.every(hasTopic) && new Set(ids).size === ids.length
  const milestonePositions = new Set<number>()
  for (const m of Object.values(milestones)) {
    requireValid(index(m.position) && !milestonePositions.has(m.position), 'milestone position')
    milestonePositions.add(m.position)
  }
  for (const w of Object.values(worksets)) {
    requireValid((w.status !== 'active' || w.id === 'POOL' || (w.activation_revision ?? 0) >= 1)
      && (w.id === 'POOL' || w.type === 'iteration') && list(w.initial_topics) && list(w.proposed_topics)
      && (w.activation_revision === null || (index(w.activation_revision) && w.activation_revision <= state.revision))
      && (!w.legacy?.imported_touched_topics || list(w.legacy.imported_touched_topics)), 'iteration')
    if (w.status === 'closed') {
      const results = w.closure?.results
      requireValid(Array.isArray(results) && list(results.map(row => row.topic))
        && results.every(row => dispositions.includes(row.disposition) && text(row.note) && text(row.evidence)), 'iteration results')
    }
  }
  const positions = new Set<string>()
  for (const [kind, parents] of Object.entries({ milestone: milestones, line: lines, workset: worksets })) {
    for (const [id, raw] of Object.entries(object(object(relations)[kind]))) {
      const row = object(raw)
      requireValid(hasTopic(id) && row.topic_id === id && row.project_id === project.id && row.version === protocolVersion
        && text(row.parent_id) && Object.hasOwn(parents, row.parent_id), 'relation')
      if (kind === 'workset') {
        const key = row.parent_id + ':' + row.position
        requireValid(index(row.position) && worksets[row.parent_id].status === 'active' && !positions.has(key), 'queue position')
        positions.add(key)
      }
    }
  }
  for (const t of Object.values(topics)) {
    requireValid(!('participation' in t || 'disposition' in t || 'position' in t)
      && relations.line[t.id] && (t.status === 'closed') === !relations.workset[t.id]
      && list(t.dependencies) && text(t.slug) && text(t.type), 'topic')
  }
  for (const t of Object.values(tasks)) {
    requireValid(hasTopic(t.topic_id) && t.id.startsWith(t.topic_id + '/') && text(t.kind)
      && optionalText(t.result) && optionalText(t.destination), 'task')
  }
}

// Store canonical JSON is UTF-8 with sorted keys. No locale-dependent ordering.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const row = object(value)
  return '{' + Object.keys(row).sort().map(k => JSON.stringify(k) + ':' + canonical(row[k])).join(',') + '}'
}

async function checkHistory(state: State, genesis: string) {
  const { history, revision } = state
  requireValid(Array.isArray(history) && history.length > 0 && history.length === revision, 'revision')
  const init = new TextEncoder().encode(canonical(history[0]))
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', init))
  requireValid(Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') === genesis, 'genesis')

  // Replay recorded changes, not commands. A Map keeps untrusted paths out of
  // object property assignment and makes missing/extra rows visible.
  const rows = new Map<string, string>()
  for (const [i, event] of history.entries()) {
    requireValid(event.revision === i + 1 && date(event.date) && (!i || event.date >= history[i-1].date)
      && text(event.action) && text(event.reason) && Array.isArray(event.changes) && event.changes.length, 'history event')
    const seen = new Set<string>()
    for (const { path, before, after } of event.changes) {
      requireValid(Array.isArray(path) && path.every(text) && (
        (path.length === 1 && path[0] === 'project') ||
        (path.length === 2 && path[0] !== 'project' && Object.hasOwn(rules, path[0])) ||
        (path.length === 3 && path[0] === 'relations' && ['line', 'milestone', 'workset'].includes(path[1])
          && Object.hasOwn(state.topics, path[2]))), 'history path')
      const key = JSON.stringify(path)
      requireValid(!seen.has(key) && (rows.get(key) ?? 'null') === canonical(before), 'history change')
      seen.add(key)
      if (after === null) rows.delete(key)
      else rows.set(key, canonical(object(after)))
    }
  }
  function match(path: string[], value: unknown) {
    const key = JSON.stringify(path)
    requireValid(rows.get(key) === canonical(value), 'snapshot/history mismatch')
    rows.delete(key)
  }
  match(['project'], state.project)
  for (const table of ['lines', 'topics', 'tasks', 'milestones', 'worksets'] as const) {
    for (const [id, row] of Object.entries(state[table])) match([table, id], row)
  }
  for (const [kind, table] of Object.entries(state.relations)) {
    for (const [id, row] of Object.entries(table)) match(['relations', kind, id], row)
  }
  requireValid(rows.size === 0, 'incomplete snapshot')
}

export async function parseState(input: unknown, manifest: Manifest): Promise<State> {
  const data = decode(input)
  requireValid(data.version === protocolVersion, 'workflow version')
  const tables = [...Object.keys(rules), 'version', 'revision', 'relations', 'history']
  requireValid(Object.keys(data).length === tables.length && tables.every(key => Object.hasOwn(data, key))
    && Object.keys(object(data.relations)).length === 3, 'workflow tables')
  checkEntities(data, manifest.project_id)
  const state = data as unknown as State
  checkRelations(state)
  await checkHistory(state, manifest.genesis)
  return state
}
