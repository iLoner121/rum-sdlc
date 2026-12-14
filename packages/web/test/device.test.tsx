import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { renderToString } from 'preact-render-to-string'
import { LocalProvider } from '@rumsdlc/sdk/local'
import { DevicePage, DeviceSession, type DeviceState } from '../src/device.js'
import { projectURL } from '../src/router.js'

const {bundle, draft} = JSON.parse(execFileSync('go', ['run', './golden'], {
  cwd: new URL('../../sdk/', import.meta.url), encoding: 'utf8',
}))
const pid = bundle.manifest.project_id
const repo = 'user/RumSDLC_board'
const view = (data: unknown) =>
  Response.json({schema_version: 'gui-view/1', data, read_at: '2026-12-10T01:02:03Z'})

function device(delay?: Promise<void>, onState?: (state: DeviceState) => void) {
  const calls: string[] = []
  const options = {offline: false, available: true, current: bundle}
  const provider = new LocalProvider(async (url, init) => {
    calls.push(url)
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.headers, undefined)
    assert.match(url, /^\/api\/v1\//)
    const [path, query] = url.split('?')
    if (path === '/api/v1/device') return view({version: '1.4.0', core_version: '4.1.2'})
    if (path === '/api/v1/projects') {
      if (!options.available) throw new Error('Device offline')
      return view({rows: [
        {project_id: pid, local_available: true, path: '/work/example', code_paths: ['/code/workspace'],
          code_status: 'directory-available', management_status: 'pending-push', last_sync: '2026-12-10T01:02:03Z'},
        {project_id: 'P-old', local_available: false, path: '/old', code_paths: [], code_status: 'unconfigured',
          error: {code: 'path-unavailable', message: '本机位置已变更'}},
      ]})
    }
    if (path === '/api/v1/projects/' + pid + '/snapshot') return view(options.current)
    if (path === '/api/v1/projects/P-old/snapshot') throw new Error('Unknown project')
    if (options.offline) throw new Error('GitHub 不可用')
    if (path === '/api/v1/remote-projects') return view({
      account: {id: 7, login: 'user'},
      rows: [repo + '_slow', repo].map((full_name, id) => ({
        repository_id: id + 1, full_name, display_name: full_name, manifest_status: 'valid', ...bundle.manifest,
        local: id ? {status: 'available', revision: bundle.state.revision} : {status: 'not-imported'},
      })),
    })
    assert.equal(path, '/api/v1/remote-projects/snapshot')
    if (new URLSearchParams(query).get('repo') !== repo) {
      await delay
      throw new Error('仓库超时')
    }
    return view({...draft, commitSha: 'b'.repeat(40),
      local: {status: 'available', comparison: 'local-ahead', revision: bundle.state.revision}})
  })
  const states: DeviceState[] = []
  const session = new DeviceSession(provider, state => {
    states.push(state)
    onState?.(state)
  })
  return {
    states, options, calls,
    read: (online = false) => session.refresh(online),
    render: (hash: string) =>
      renderToString(<DevicePage session={session} state={states.at(-1)!} initialHash={hash}/>),
  }
}

test('local directory only shows searchable project links, paths, sync state and diagnostics', async () => {
  const {read, render, states} = device()
  await read()
  const [local] = states.at(-1)!.result!.data
  const page = render('#/local')
  assert.doesNotMatch(page, /topic-list|active-plans|<progress|进行中|待评审|关注项目|汇总|个项目/)
  assert.doesNotMatch(page, /需求|Query|Gateway|第二轮|t001|\/topics\//)
  assert.match(page, /本机位置已变更/)
  assert.match(page, /\/work\/example/)
  assert.match(page, /待推送/)
  assert.match(page, /<details[^>]*><summary>路径与同步<\/summary>.*?复制工程路径.*?目录可用.*?\/code\/workspace.*?上次同步.*?<\/details>/s)
  const href = 'href="' + projectURL(local) + '"'
  for (const term of ['', local.project.name, '/work/example', 'WORKSPACE']) {
    const html = render('#/local?q=' + encodeURIComponent(term)).replaceAll('&amp;', '&')
    assert.ok(html.includes(href))
    assert.ok(html.includes(local.project.name))
  }
  const empty = render('#/local?q=missing').replaceAll('&amp;', '&')
  assert.ok(!empty.includes(href))
  assert.ok(!empty.includes(local.project.name))
})

test('unreadable local snapshots keep diagnostics even without the board summary', async () => {
  const {read, render, options, states} = device()
  options.current = {...bundle, state: {}}
  await read()
  const error = states.at(-1)!.result!.sources.find(source => source.source.locator === pid)?.error
  assert.ok(error)
  const html = render('#/local')
  assert.match(html, /\/work\/example/)
  assert.match(html, /本机位置已变更/)
  assert.doesNotMatch(html, /汇总|个项目/)
})

test('device starts offline, supports legacy navigation and refreshes unsynced revisions', async () => {
  const {read, render, options, calls} = device()
  await read()
  assert.match(render('#/cloud'), /加载在线项目/)
  const detail = '#/projects/' + pid + '/topics/T1?tab=tasks'
  assert.match(render(detail), /t001/)
  assert.match(render(detail), new RegExp('revision ' + bundle.state.revision))
  options.current = draft
  await read()
  assert.match(render(detail), new RegExp('revision ' + draft.state.revision))
  assert.ok(calls.every(call => !call.includes('remote-projects')))
})

test('explicit GitHub load preserves local data, distinguishes a failed repo and drills into the remote snapshot', async () => {
  const {states, read, render} = device()
  await read(true)
  const {result} = states.at(-1)!
  assert.deepEqual(result?.coverage, {total: 4, fresh: 2, stale: 0, failed: 2})
  const [local, remote] = result!.data
  assert.equal(local.source.projectId, remote.source.projectId)
  assert.match(render('#/cloud'), /本地领先待同步/)
  assert.match(render('#/cloud'), /返回本机项目/)
  assert.match(render('#/cloud'), /仓库超时/)
  const online = render('#/cloud?q=' + encodeURIComponent(remote.project.name))
  assert.ok(online.replaceAll('&amp;', '&').includes(projectURL(remote)))
  assert.doesNotMatch(online, /本机未导入/)
  assert.match(render('#/cloud?q=_slow'), /本机未导入/)
  assert.doesNotMatch(render('#/cloud?q=_slow'), /本地领先待同步/)
  assert.match(render('#/board'), /本机已导入/)
  assert.match(render(projectURL(local)), /查看在线版本/)
  assert.match(render(projectURL(remote)), /查看本机版本/)
  assert.match(render(projectURL(remote, 'iterations', {selected: 'ITER-002'})), /草案提议/)
  assert.match(render(projectURL(local, 'iterations', {selected: 'ITER-002'})), /本轮已结束/)
  await read(false)
  assert.doesNotMatch(render('#/board'), /RumSDLC_board/)
  assert.match(render('#/cloud'), /加载在线项目/)
})

test('discovery failures remain isolated and never retain the old account on refresh', async () => {
  const {options, read, render, states} = device()
  options.available = false
  await read(true)
  assert.match(render('#/board'), /本机登记信息不可读/)
  assert.match(render('#/board'), /RumSDLC_board/)
  options.available = true
  options.offline = true
  await read(true)
  assert.match(render('#/board'), /GitHub 不可用/)
  assert.doesNotMatch(render('#/board'), /RumSDLC_board/)
  assert.deepEqual(states.at(-1)?.result?.data.map(p => p.source.origin), ['local'])
})

test('a discovery timeout counts as unavailable on the board before a project ID is known', async () => {
  const provider = new LocalProvider(async path => path.endsWith('/remote-projects')
    ? view({account: {id: 7, login: 'user'}, rows: [
        {full_name: repo, manifest_status: 'unavailable', error: {message: '发现超时'}},
        {full_name: 'user/RumSDLC_empty', manifest_status: 'missing'},
      ]})
    : view({rows: []}))
  const states: DeviceState[] = []
  const session = new DeviceSession(provider, state => states.push(state))
  await session.refresh(true)
  const state = states.at(-1)!
  assert.deepEqual(state.result?.coverage, {total: 1, fresh: 0, stale: 0, failed: 1})
  const board = renderToString(<DevicePage session={session} state={state} initialHash="#/board"/>)
  assert.match(board, /发现超时/)
  assert.doesNotMatch(board, /RumSDLC_empty/)
})

test('switching back to local invalidates an in-flight remote discovery', async () => {
  let start!: () => void
  let accept!: (response: Response) => void
  const entered = new Promise<void>(resolve => { start = resolve })
  const discovery = new Promise<Response>(resolve => { accept = resolve })
  const provider = new LocalProvider(async path => {
    if (path.endsWith('/remote-projects')) {
      start()
      return discovery
    }
    return view({rows: []})
  })
  const states: DeviceState[] = []
  const session = new DeviceSession(provider, state => states.push(state))
  const pending = session.refresh(true)
  await entered
  await session.refresh(false)
  accept(view({account: {login: 'previous'}, rows: []}))
  await pending
  assert.equal(states.at(-1)?.online, false)
  assert.equal(states.at(-1)?.discovery, undefined)
})

test('discovery and fast repositories surface before a slow first repo, whose late result is ignored', async () => {
  let finish!: () => void
  let ready!: () => void
  const delayed = new Promise<void>(resolve => { finish = resolve })
  const healthy = new Promise<void>(resolve => { ready = resolve })
  const {read, render, states} = device(delayed, state => {
    if (state.result?.data.some(p => p.source.origin === 'github')) ready()
  })
  const loading = read(true)
  await healthy
  const discovery = states.find(state => state.discovery)
  assert.deepEqual(discovery?.result?.data.map(p => p.source.origin), ['local'])
  assert.deepEqual(states.at(-1)?.result?.coverage, {total: 4, fresh: 2, stale: 0, failed: 1})
  const page = render('#/cloud')
  assert.match(page, /读取中/)
  assert.match(page, /本机未导入/)
  assert.match(page, /本地领先待同步/)
  assert.match(page, /origin=github/)
  assert.doesNotMatch(page, /快照不可用/)
  await read(false)
  const before = states.length
  finish()
  await loading
  assert.equal(states.length, before)
  assert.doesNotMatch(render('#/board'), /RumSDLC_board/)
})
