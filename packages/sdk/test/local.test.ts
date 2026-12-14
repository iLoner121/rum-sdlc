import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { RumClient, documentPath, resolveDocumentLink } from '../src/index.js'
import { LocalProvider } from '../src/local.js'

const sdk = new URL('../', import.meta.url)
const { bundle, draft, expected } = JSON.parse(execFileSync('go', ['run', './golden'], { cwd: sdk, encoding: 'utf8' }))
const pid = bundle.manifest.project_id
const ids = (topics: { id: string }[]) => topics.map(t => t.id)

test('LocalProvider uses the running CLI without credentials or writes', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rum-sdk-')))
  const cli = join(root, process.platform === 'win32' ? 'rum.exe' : 'rum')
  const meta = join(root, 'meta')
  const registry = join(root, 'registry.json')
  let stop: (() => Promise<void>) | undefined
  t.after(async () => {
    await stop?.()
    rmSync(root, { recursive: true, force: true })
  })
  execFileSync('go', ['build', '-buildvcs=false', '-o', cli, './cmd/rum'], { cwd: new URL('../../', sdk) })

  const context = documentPath('topics', expected.detail.topic.id, 'context')
  const design = resolveDocumentLink(context, 'DESIGN.md#plan')!
  mkdirSync(join(meta, 'documents/topics', expected.detail.topic.id), { recursive: true })
  writeFileSync(join(meta, context), '[方案](DESIGN.md#plan)')
  writeFileSync(join(meta, design.path), '# Plan')
  writeFileSync(join(meta, '.rumsdlc-project.json'), JSON.stringify(bundle.manifest))
  writeFileSync(join(meta, 'project-config.json'), JSON.stringify(bundle.config))
  writeFileSync(join(meta, 'state.json'), JSON.stringify(draft.state))
  writeFileSync(registry, JSON.stringify({
    format: 'rumsdlc-device/1', projects: {
      [pid]: { path: meta, code_paths: [join(root, 'absent')] },
      'P-missing': { path: join(root, 'missing') },
    },
  }))
  const files = () => [registry, ...readdirSync(meta, { recursive: true, encoding: 'utf8' }).map(p => join(meta, p))]
    .sort().map(p => [p, statSync(p).mtimeMs, statSync(p).isFile() && readFileSync(p, 'utf8')])
  const before = files()
  const server = spawn(cli, ['--home', root, 'ui', '--no-open'], {
    env: { ...process.env, PATH: '', GH_TOKEN: '', GITHUB_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(server, 'exit')
  stop = async () => { server.kill(); await exited }
  const output = createInterface({ input: server.stdout })
  const [line] = await Promise.race([
    once(output, 'line', { signal: AbortSignal.timeout(15_000) }),
    exited.then(([code]) => { throw new Error('rum ui exited before serving, code ' + code) }),
  ])
  const base = /^RumSDLC read-only UI: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line)?.[1]
  assert.ok(base, line)
  const local = new LocalProvider((path, options) => fetch(new URL(path, base), options))
  const client = new RumClient([local, local.remote])
  assert.equal((await local.device()).readonly, true)
  const rows = await local.discover()
  const row = rows.find(item => item.project_id === pid)!
  assert.equal(row.code_status, 'path-unavailable')
  assert.equal(rows.find(item => !item.local_available)?.error?.code, 'path-unavailable')
  const first = await client.load(rows.map(item => item.ref))
  assert.deepEqual(first.coverage, { total: 2, fresh: 1, stale: 0, failed: 1 })
  const proposed = first.data[0].iteration('ITER-002')
  assert.equal(proposed.basis, 'draft-proposal')
  assert.deepEqual(ids(proposed.rows), ids(expected.draft.rows))
  await assert.rejects(local.remote.discover(), /GitHub/)
  assert.deepEqual(files(), before)

  writeFileSync(join(meta, 'state.json'), JSON.stringify(bundle.state))
  const updated = files()
  await assert.rejects(client.document(first.data[0], context), /refresh/)
  const [project] = (await client.load([row.ref])).data
  assert.equal(project.revision, bundle.state.revision)
  assert.deepEqual(project.topic_counts, expected.overview.topic_counts)
  assert.deepEqual(ids(project.members('M1')), ids(expected.members.rows))
  assert.deepEqual(ids(project.iteration('ITER-001').rows), ids(expected.closed.rows))
  assert.deepEqual(ids(project.iteration('ITER-002').rows), ids(expected.scope.rows))
  assert.deepEqual(ids(project.poolTopics()), ids(expected.pool.rows))
  assert.equal(project.detail('T1').tasks[0].result, expected.detail.tasks[0].result)
  assert.equal(await client.document(project, context), '[方案](DESIGN.md#plan)')
  assert.equal(await client.document(project, design.path), '# Plan')
  assert.equal(await client.document(project, 'documents/absent.md'), null)
  assert.deepEqual(files(), updated)
})

test('device GitHub snapshots and documents require the last verified discovery identity', async () => {
  const repo = 'alice/RumSDLC_test'
  const commit = 'a'.repeat(40)
  const local = new LocalProvider(async (url, options) => {
    assert.equal(options.mode, 'same-origin')
    assert.equal(options.headers, undefined)
    const { pathname, searchParams: query } = new URL(url, 'http://127.0.0.1')
    const view = (data: unknown) => Response.json({ schema_version: 'gui-view/1', data, read_at: new Date().toISOString() })
    if (pathname === '/api/v1/remote-projects') return view({
      account: { id: 7, login: 'alice' },
      rows: [
        { full_name: repo, repository_id: 3, manifest_status: 'valid', ...bundle.manifest },
        { full_name: 'alice/RumSDLC_invalid', manifest_status: 'invalid' },
      ],
    })
    assert.equal(query.get('repo'), repo)
    assert.equal(query.get('account_id'), '7')
    assert.equal(query.get('repo_id'), '3')
    assert.equal(query.get('project_id'), pid)
    assert.equal(query.get('genesis'), bundle.manifest.genesis)
    if (pathname === '/api/v1/remote-projects/snapshot') {
      return view({ ...bundle, commitSha: commit, local: { status: 'available', comparison: 'local-ahead' } })
    }
    assert.equal(pathname, '/api/v1/remote-projects/document')
    assert.equal(query.get('commit'), commit)
    return view({ exists: true, content: '远端内容' })
  })
  const { rows } = await local.remote.discover()
  assert.equal(rows[1].ref, undefined)
  const client = new RumClient([local, local.remote])
  const [project] = (await client.load([rows[0].ref!])).data
  assert.equal(local.remote.pairing(project).comparison, 'local-ahead')
  const path = documentPath('project', pid)
  assert.equal(await client.document(project, path), '远端内容')
  await local.remote.discover()
  await assert.rejects(client.document(project, path), /刷新/)
})
