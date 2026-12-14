import type {
  HistoryEvent, Iteration, IterationProgress, Priority, ProjectSourceRef, ProjectView, Scope, SnapshotBundle, Workset,
  Source, Topic, TopicFilter,
} from './model.js'
import { dispositions, parseConfig, parseManifest, parseState, statuses } from './validate.js'
import type { State } from './validate.js'

function counts(rows: Topic[], historical = false) {
  const result: Record<string, number> = Object.fromEntries((historical ? dispositions : statuses).map(key => [key, 0]))
  for (const topic of rows) result[historical ? topic.disposition! : topic.status]++
  return result
}

function compare(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0 }
const byId = (a: {id: string}, b: {id: string}) => compare(a.id, b.id)
const byNumber = (a: Topic, b: Topic) => Number(a.short_id.slice(1)) - Number(b.short_id.slice(1))
const byUpdate = (a: Topic, b: Topic) => compare(b.updatedAt, a.updatedAt) || b.updatedRevision - a.updatedRevision
const priorities = ['P0', 'P1', 'P2', 'P3']

export function filterTopics(rows: Topic[], filter: TopicFilter = {}): Topic[] {
  const { priority, milestone_id, line_id, workset_id, sort } = filter
  const selected = filter.status?.split(',')
  if (filter.status && selected?.some(s => !statuses.includes(s))) throw new Error('Unknown topic status')
  if (priority && priority !== 'unset' && !priorities.includes(priority)) throw new Error('Invalid priority')
  if ((filter.status || priority || line_id || milestone_id || workset_id || sort) && rows.some(row => row.disposition)) {
    throw new Error('Frozen results cannot use current filters')
  }
  const query = filter.query?.trim().toLowerCase()
  const result = rows.filter(t =>
    (!filter.status || selected?.includes(t.status)) &&
    (!priority || priority === (t.priority ?? 'unset')) &&
    (!milestone_id || milestone_id === t.relations.milestone_id) &&
    (!line_id || line_id === t.relations.line_id) &&
    (!workset_id || workset_id === t.relations.workset_id) &&
    (!query || [t.name, t.short_id, t.id].join(' ').toLowerCase().includes(query)))
  if (sort === 'number') result.sort(byNumber)
  if (sort === 'updated') result.sort(byUpdate)
  if (sort === 'priority') result.sort((a, b) => compare(a.priority ?? 'unset', b.priority ?? 'unset') || byUpdate(a, b))
  if (filter.offset === undefined && filter.limit === undefined) return result
  const { offset = 0, limit = 30 } = filter
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('Invalid page range')
  }
  return result.slice(offset, offset + limit)
}

export function aggregate(projects: ProjectView[], filter?: TopicFilter) {
  const topics = filterTopics(projects.flatMap(view => view.topics), filter)
  return { topics, topic_counts: counts(topics), projectCount: projects.length }
}

// Match core.Query(history): immutable paths, as well as old and new references.
// One event can touch the same Topic several times but contributes only once.
function indexHistory(state: State) {
  const numbers = new Map<string, string>()
  const events = new Map<string, HistoryEvent[]>()
  for (const event of state.history) {
    const related = new Set<unknown>()
    for (const { path, before, after } of event.changes) {
      const [table, id] = path
      if (table === 'topics' && !before && after && !numbers.has(id)) numbers.set(id, 'T' + (numbers.size + 1))
      for (const part of path) related.add(part)
      for (const value of [before, after]) {
        if (value) for (const field of ['id', 'topic_id', 'parent_id']) related.add(value[field])
      }
    }
    for (const id of related) {
      if (typeof id !== 'string' || !Object.hasOwn(state.topics, id)) continue
      if (!events.has(id)) events.set(id, [])
      events.get(id)!.push(event)
    }
  }
  return { numbers, events }
}

function activeProgress(
  w: Workset, history: HistoryEvent[], current: Topic[], requireTopic: (id: string) => Topic, scope: Scope,
): IterationProgress {
  const id = w.id
  // Only changes since activation can add to this round's participation.
  const ever = new Set([...w.initial_topics, ...(w.legacy?.imported_touched_topics ?? [])])
  for (let i = w.activation_revision! - 1; i < history.length; i++) {
    for (const { path, before, after } of history[i].changes) {
      if (path[0] === 'relations' && path[1] === 'workset' && (before?.parent_id === id || after?.parent_id === id)) {
        ever.add(path[2])
      }
    }
  }
  const ended: Topic[] = [], removed = new Set<string>()
  for (const tid of ever) {
    const t = requireTopic(tid)
    if (t.closure?.memberships?.workset_id === id) ended.push(t)
    else if (t.relations.workset_id !== id) removed.add(tid)
  }
  const closedAt = (t: Topic) => t.closure!.memberships!.revision
  ended.sort((a, b) => closedAt(a) - closedAt(b) || byId(a, b))
  const rows: Topic[] = []
  let next = 0
  function add(t: Topic, participation: Topic['participation'], position = next) {
    rows.push({ ...t, participation, position, current_workset_id: t.relations.workset_id })
    next = position + 1
  }
  for (const t of current) add(t, 'current', t.position)
  if (scope !== 'current') for (const t of ended) add(t, 'completed-in-round')
  if (scope === 'history') {
    for (const tid of w.initial_topics) if (removed.delete(tid)) add(requireTopic(tid), 'removed')
    for (const tid of [...removed].sort()) add(requireTopic(tid), 'removed')
  }
  return {
    basis: 'derived-participation', scope, rows, total: rows.length, counts: counts(rows),
    current_queue_count: current.length, closed_in_round_count: ended.length, ever_selected_count: ever.size,
  }
}

function projectTopics(state: State, source: Source) {
  const { numbers, events } = indexHistory(state)
  const index = new Map<string, Topic>()
  const topics = Object.values(state.topics).map(t => {
    const last = events.get(t.id)?.at(-1)
    const short_id = numbers.get(t.id)
    if (!last || !short_id) throw new Error('Missing Topic history')
    const { line, milestone, workset } = state.relations
    const level = t.extensions['rum-topic-priority']?.level
    const priority = typeof level === 'string' && priorities.includes(level) ? level as Priority : undefined
    const topic: Topic = {
      ...t, source, short_id, priority, updatedAt: last.date, updatedRevision: last.revision,
      relations: {
        topic_id: t.id, line_id: line[t.id].parent_id, milestone_id: milestone[t.id]?.parent_id ?? null,
        workset_id: workset[t.id]?.parent_id ?? null, revision: state.revision,
      },
    }
    index.set(t.id, topic)
    index.set(short_id, topic)
    return topic
  }).sort(byNumber)
  function requireTopic(id: string) {
    const topic = index.get(id)
    if (!topic) throw new Error('Unknown Topic')
    return topic
  }
  function queue(id: string): Topic[] {
    return topics.filter(t => t.relations.workset_id === id)
      .map(t => ({ ...t, position: state.relations.workset[t.id].position }))
      .sort((a, b) => a.position - b.position)
  }

  return {
    topics, topic_counts: counts(topics),
    topic: (id: string) => index.get(id),
    members: (id: string) => topics.filter(t => t.relations.milestone_id === id).sort(byId),
    poolTopics: () => queue(state.project.pool_id),
    detail(id: string) {
      const topic = requireTopic(id)
      const tasks = Object.values(state.tasks).filter(t => t.topic_id === topic.id).sort(byId)
        .map(t => ({ ...t, topic_short_id: topic.short_id, short_id: t.id.replace(topic.id, topic.short_id) }))
      return { topic, tasks, history: events.get(topic.id)! }
    },
    iteration(id: string, scope: Scope = 'scope'): IterationProgress {
      const w = state.worksets[id]
      if (w?.type !== 'iteration' || !['current', 'scope', 'history'].includes(scope)) throw new Error('Invalid iteration')
      if (w.status === 'draft') {
        const rows = w.proposed_topics.map(requireTopic)
        return { rows, scope, basis: 'draft-proposal', total: rows.length, counts: counts(rows) }
      }
      if (w.status === 'closed') {
        const rows = scope === 'current' ? [] : w.closure!.results!.map(({ topic, disposition, note, evidence }) => ({
          ...requireTopic(topic), topic, priority: undefined, disposition, note, evidence,
        }))
        return { rows, scope, basis: 'historical-results', total: rows.length, counts: counts(rows, true) }
      }

      return activeProgress(w, state.history, queue(id), requireTopic, scope)
    },
  }
}

export async function parseSnapshot(ref: ProjectSourceRef, bundle: SnapshotBundle): Promise<ProjectView> {
  const manifest = parseManifest(bundle.manifest)
  const config = parseConfig(bundle.config)
  if (!ref.locator.trim() || (ref.projectId !== undefined && ref.projectId !== manifest.project_id)) throw new Error('Project identity mismatch')
  const source = { origin: ref.origin, locator: ref.locator, projectId: manifest.project_id }
  const state = await parseState(bundle.state, manifest)
  const projection = projectTopics(state, source)
  return {
    ...projection, source, manifest, config, project: state.project, revision: state.revision,
    commitSha: bundle.commitSha, syncedAt: bundle.syncedAt ?? new Date().toISOString(), status: bundle.status ?? 'fresh',
    milestones: Object.values(state.milestones).sort((a, b) => a.position - b.position),
    iterations: Object.values(state.worksets).filter((w): w is Iteration => w.type === 'iteration').sort(byId),
    lines: Object.values(state.lines).sort(byId), pool: state.worksets[state.project.pool_id],
    key(entityType, id) {
      let canonicalId = id
      if (entityType === 'topics' || entityType === 'tasks') {
        const topic = projection.topic(id.split('/')[0])
        if (!topic) throw new Error('Unknown Topic')
        canonicalId = id.replace(/^[^/]+/, topic.id)
        if (entityType === 'topics' ? canonicalId !== topic.id : !Object.hasOwn(state.tasks, canonicalId)) {
          throw new Error('Invalid entity reference')
        }
      }
      return { ...source, entityType, canonicalId }
    },
  }
}
