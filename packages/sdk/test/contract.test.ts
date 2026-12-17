import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import {
  aggregate, documentPath, filterTopics, MemoryProvider, parseConfig, parseManifest, parseSnapshot,
  resolveDocumentLink, RumClient,
} from '@rumsdlc/sdk'
import type { ProjectSourceRef, RepositoryProvider, Topic } from '@rumsdlc/sdk'

// Generate at test time: changes to Go semantics cannot leave stale expectations green.
const { bundle, draft, expected } = JSON.parse(execFileSync('go', ['run', './golden'], {
  cwd: new URL('../', import.meta.url), encoding: 'utf8',
}))
const ref: ProjectSourceRef = { origin: 'memory', locator: 'demo' }
const memory = new MemoryProvider({ demo: bundle, draft })
const client = new RumClient([memory])
const loaded = await client.load([ref, { ...ref, locator: 'draft' }])

assert.equal(loaded.coverage.fresh, 2, JSON.stringify(loaded.sources))
const [project, proposal] = loaded.data

// Compare the actual ordered Go projection while permitting extra SDK presentation fields.
function matchTopics(actual: Topic[], wanted: Record<string, unknown>[]) {
  assert.equal(actual.length, wanted.length)
  actual.forEach((topic, i) => {
    assert.equal(topic.priority, wanted[i].priority)
    for (const [field, value] of Object.entries(wanted[i])) {
      assert.deepEqual(Reflect.get(topic, field), value, topic.short_id + '.' + field)
    }
  })
}

test('Go overview, creation order, member ordering and priority/search filters', () => {
  assert.deepEqual(project.project, expected.overview.project)
  assert.equal(project.revision, expected.overview.revision)
  assert.deepEqual(project.topic_counts, expected.overview.topic_counts)
  matchTopics(project.topics, expected.all.rows)
  matchTopics(filterTopics(project.topics, { status: 'planned,active', offset: 1, limit: 2 }), expected.page.rows)
  assert.throws(() => filterTopics(project.topics, { limit: 201 }))
  matchTopics(project.members('M1'), expected.members.rows)
  matchTopics(project.poolTopics(), expected.pool.rows)
  matchTopics(filterTopics(project.topics, { priority: 'unset' }), expected.unset.rows)
  matchTopics(filterTopics(project.topics, {
    priority: 'P0', status: 'active,review', query: ' QUERy ', milestone_id: 'M0',
  }), expected.filter.rows)
  assert.throws(() => filterTopics(project.topics, { status: 'done' }))
  assert.throws(() => filterTopics(project.topics, { priority: 'P4' }))
})

test('Go detail, history, tasks and latest revision use the canonical identity', () => {
  const detail = project.detail('T1')
  const { tasks, topic, history } = detail
  assert.deepEqual(detail, project.detail(topic.id))
  assert.deepEqual(tasks, expected.detail.tasks)
  assert.deepEqual(history, expected.detail.history)
  assert.equal(topic.updatedAt, history.at(-1)?.date)
  assert.equal(topic.updatedRevision, history.at(-1)?.revision)
  assert.equal(project.key('tasks', 'T1/t001').canonicalId, tasks[0].id)
  assert.equal(filterTopics(project.topics, { sort: 'updated' })[0], topic)
  assert.equal(filterTopics(project.topics, { sort: 'priority' })[0], topic)
  for (const id of ['T0', 'T01', 'T999', 'T1/x']) assert.equal(project.topic(id), undefined)
})

test('draft proposals, all active scopes, and frozen outcomes agree with Go', () => {
  const proposed = proposal.iteration('ITER-002')
  assert.equal(proposed.basis, expected.draft.basis)
  matchTopics(proposed.rows, expected.draft.rows)
  for (const scope of ['current', 'scope', 'history'] as const) {
    const progress = project.iteration('ITER-002', scope)
    const { rows, revision, offset, ...stats } = expected[scope]
    const { rows: actual, ...projection } = progress
    assert.deepEqual(projection, stats)
    matchTopics(actual, rows)
  }
  const closed = project.iteration('ITER-001')
  assert.equal(closed.basis, expected.closed.basis)
  assert.deepEqual(closed.counts, expected.closed.counts)
  matchTopics(closed.rows, expected.closed.rows)
  assert.equal(project.iteration('ITER-001', 'current').total, 0)
  assert.throws(() => filterTopics(closed.rows, { status: 'active' }))
  assert.throws(() => project.iteration('POOL'))
})

test('duplicate IDs across repositories, lazy documents and partial coverage', async () => {
  const path = documentPath('topics', project.detail('T1').topic.id, 'context')
  const client = new RumClient([new MemoryProvider({
    one: { ...bundle, documents: { [path]: 'One' } }, two: { ...bundle, documents: { [path]: 'Two' } },
  })])
  const result = await client.load(['one', 'two', 'missing'].map(locator => ({ ...ref, locator })))
  assert.deepEqual(result.coverage, { total: 3, fresh: 2, stale: 0, failed: 1 })
  assert.equal(result.sources[2].status, 'failed')
  const [one, two] = result.data
  for (const [table,id] of [['topics', 'T1'],['milestones', 'M1'],['worksets', 'ITER-001']]) {
    assert.notDeepEqual(one.key(table,id), two.key(table,id))
  }
  assert.equal(one.key('topics', 'T1').canonicalId, project.detail('T1').topic.id)
  assert.deepEqual(await Promise.all(result.data.map(p => client.document(p, path))), ['One', 'Two'])
  assert.equal(aggregate(result.data, { status: 'review' }).topic_counts.review, 2)
  await assert.rejects(client.document(one, 'documents/../outside.md'))
})

test('cached preview, timeout and stale source never count as fresh', async () => {
  const provider: RepositoryProvider = {
    origin: 'github',
    async cached() { return { ...bundle, syncedAt: '2026-11-08T00:00:00Z' } },
    async load(ref) {
      if (ref.locator === 'offline') throw new Error('Timeout')
      return { ...bundle, status: 'stale-cache', error: 'Unavailable', syncedAt: '2026-11-08T00:00:00Z' }
    },
    async document() { return null },
  }
  const client = new RumClient([provider, memory])
  const refs: ProjectSourceRef[] = [ref, { origin: 'github', locator: 'offline' }, { origin: 'github', locator: 'stale' }]
  let previews = 0
  const result = await client.load(refs, preview => {
    previews++
    assert.deepEqual(preview.coverage, { total: 3, fresh: 0, stale: 2, failed: 1 })
  })
  assert.equal(previews, 1)
  assert.deepEqual(result.coverage, { total: 3, fresh: 1, stale: 1, failed: 1 })
  assert.equal(result.sources[1].error, 'Timeout')
  assert.equal(result.sources[2].syncedAt, '2026-11-08T00:00:00Z')
  assert.equal(result.data[1].source.origin, 'github')
})

test('malformed or inconsistent inputs fail before reaching consumers', async () => {
  assert.throws(() => parseManifest('{"format":"x","format":"y"}'), /duplicate/)
  assert.throws(() => parseConfig({ ...bundle.config, format: 'rum-workspace/999' }))
  const forged = structuredClone(bundle.config)
  forged.repositories.code.url = 'https://example:password@server/hidden'
  assert.throws(() => parseConfig(forged))
  assert.throws(() => parseConfig('{"id":9007199254740993}'), /number range/)
  await assert.rejects(parseSnapshot({ ...ref, projectId: 'P-other' }, bundle))
  await assert.rejects(parseSnapshot(ref, { ...bundle, manifest: { ...bundle.manifest, genesis: '0'.repeat(64) } }))
  for (const change of [{ version: '5' }, { tasks: {} }, { relations: {} }, { revision: 1 }]) {
    await assert.rejects(parseSnapshot(ref, { ...bundle, state: { ...bundle.state, ...change } }))
  }
  const state = structuredClone(bundle.state)
  state.history.at(-1).changes[0].before = null
  await assert.rejects(parseSnapshot(ref, { ...bundle, state }), /history/)
  const actual = await parseSnapshot(ref, { ...bundle, state: JSON.stringify(bundle.state) })
  assert.deepEqual(actual.topics, project.topics)
})

test('managed document paths contain only canonical resources and safe relative links', () => {
  const id = project.detail('T1').topic.id
  const base = documentPath('topics', id, 'context')
  assert.equal(documentPath('tasks', id + '/t001'), 'documents/topics/' + id + '/tasks/t001.md')
  assert.deepEqual(resolveDocumentLink(base, '#概要'), { path: base, anchor: '概要' })
  assert.deepEqual(resolveDocumentLink(base, 'DESIGN.md#%E7%AB%A0'), { path: documentPath('topics',id, 'design'), anchor: '章' })
  assert.deepEqual(resolveDocumentLink(base, '../../worksets/POOL/DESCRIPTION.md'), { path: documentPath('worksets', 'POOL'), anchor: '' })
  for (const href of ['https://example.com/x.md', '../../../x.md', '%2fetc/a.md', '%2e%2e/../../a.md',
    'C%3Aa.md', 'bad%5cfile.md', 'x.txt', '//example.com/x.md', 'no%xx.md', 'file.md?q']) {
    assert.equal(resolveDocumentLink(base, href), null, href)
  }
})

test('a transient orphan in participation history fails only its source', async () => {
  const state = structuredClone(bundle.state)
  const path = ['relations', 'workset', 'T-20261108-ffffffff']
  const membership = { parent_id: 'ITER-002', topic_id: path[2], position: 10 }
  state.history.at(-2).changes.push({path, before: null, after: membership})
  state.history.at(-1).changes.push({path, before: membership, after: null})
  const client = new RumClient([new MemoryProvider({bad: {...bundle, state}, healthy: bundle})])
  const result = await client.load(['bad', 'healthy'].map(locator => ({...ref, locator})))
  assert.deepEqual(result.coverage, {total: 2, fresh: 1, failed: 1, stale: 0})
  assert.match(result.sources[0].error!, /history path/)
  assert.ok(result.data[0].iteration('ITER-002', 'history').rows.length)
})

test('flexible workspace declarations retain all repository identities and roles', () => {
  const meta = { role: 'meta', description: 'management', path: '.' }
  const api = { role: 'source', description: 'API', path: './services/api', extensions: { region: 'test' } }
  const config = { ...bundle.config, format: 'rum-workspace/6', repositories: { meta, api } }
  const result = parseConfig(config)
  assert.deepEqual(result.repositories.api?.extensions, api.extensions)
  assert.equal(result.repositories.code, undefined)
  for (const invalid of [{ role: 'meta' }, { path: '../api' }, { path: '.' }, { path: 'x/.git/foo' }, { path: 'documents/api' }]) {
    assert.throws(() => parseConfig({ ...config, repositories: { meta, api: { ...api, ...invalid } } }))
  }
})
