import { useEffect, useState } from 'preact/hooks'
import { RumClient, sourceCoverage, type MultiSourceResult, type ProjectView, type SourceStatus } from '@rumsdlc/sdk'
import type { Device, LocalProject, LocalProvider, Pairing, RemoteDiscovery } from '@rumsdlc/sdk/local'
import { App } from './app.js'
import { parseRoute, projectURL } from './router.js'
import { Copy, label, Notice, Status } from './ui.js'

type Result = MultiSourceResult<ProjectView[]>
export interface DeviceState {
  rows: LocalProject[]
  loading: boolean
  online: boolean
  device?: Device
  discovery?: RemoteDiscovery
  result?: Result
  error?: string
}

function combine(results: Result[], unavailable: SourceStatus[], total: number): Result {
  const sources = results.flatMap(result => result.sources).concat(unavailable)
  return {data: results.flatMap(result => result.data), sources, coverage: sourceCoverage(sources, total)}
}

export class DeviceSession {
  readonly client: RumClient
  private generation = 0

  constructor(readonly local: LocalProvider, private publish: (state: DeviceState) => void) {
    this.client = new RumClient([local, local.remote])
  }

  async refresh(online: boolean) {
    const current = ++this.generation
    let state: DeviceState = {loading: true, rows: [], online}
    // Do not keep a previous GitHub account's snapshots visible during revalidation.
    this.publish(state)
    try {
      const [device, projects] = await Promise.allSettled([this.local.device(), this.local.discover()])
      if (current !== this.generation) return
      const rows = projects.status === 'fulfilled' ? projects.value : []
      const result = await this.client.load(rows.map(row => row.ref))
      state = {
        ...state, rows, result, device: device.status === 'fulfilled' ? device.value : undefined,
        error: projects.status === 'rejected' ? '本机登记信息不可读，请核对本机服务。' : undefined,
      }
      if (current !== this.generation || !online) return
      this.publish(state)
      const discovery = await this.local.remote.discover()
      if (current !== this.generation) return
      const refs = discovery.rows.flatMap(row => row.ref ? [row.ref] : [])
      // Discovery can time out before there is a verified project ID to load.
      const unavailable = discovery.rows.filter(row => row.manifest_status === 'unavailable')
        .map<SourceStatus>(row => ({
          source: {origin: 'github', locator: row.full_name},
          status: 'failed', error: row.error?.message ?? '无法核验仓库身份',
        }))
      const total = result.coverage.total + refs.length + unavailable.length
      // Stable discovery order, even when a later repository finishes first.
      const completed = [result]
      const publish = () => {
        state = {...state, discovery, result: combine(completed, unavailable, total)}
        this.publish(state)
      }
      publish()
      let next = 0
      const worker = async () => {
        while (current === this.generation && next < refs.length) {
          const index = next++
          completed[index + 1] = await this.client.load([refs[index]])
          if (current === this.generation) publish()
        }
      }
      await Promise.all(Array.from({length: Math.min(3, refs.length)}, worker))
    } catch (error) {
      const message = error instanceof Error ? error.message : '请重试'
      state = {...state, error: [state.error, '读取失败 · ' + message].filter(Boolean).join(' ')}
    } finally {
      if (current === this.generation) this.publish({...state, loading: false})
    }
  }
}

const syncState = new Map([
  ['synced', '已同步'], ['pending-push', '待推送'], ['conflict', '同步冲突'],
  ['disabled', '同步已停用'], ['local-only', '仅本机'],
])
const codeState = {'directory-available': '目录可用', 'path-unavailable': '路径不可用', unconfigured: '未配置'}

function LocalInfo({row}: {row: LocalProject}) {
  const status = syncState.get(row.management_status) ?? (row.sync_enabled ? '待核实' : '未启用同步')
  return <div>
    <div class="row">
      <small>管理库 · {status}</small>
      <small>源码 · {codeState[row.code_status]}</small>
      {row.last_sync && <small>上次同步 {new Date(row.last_sync).toLocaleString()}</small>}
    </div>
    <div class="row">
      <small>{row.path}</small>
      {row.path && <Copy label="复制工程路径" value={row.path}/>}
    </div>
    {row.code_paths.map(path => <div key={path} class="muted">代码目录 · {path}</div>)}
  </div>
}

function Registry({rows}: {rows: LocalProject[]}) {
  return <>
    <p class="muted">已登记 {rows.length} 个项目 · 目录可用性不代表代码已通过验证。</p>
    {rows.filter(row => !row.local_available).map(row =>
      <Notice key={row.project_id}>
        <strong>{row.name || row.project_id} · {label(row.error?.code ?? 'unavailable')}</strong>
        <p>{row.error?.message}</p>
        <LocalInfo row={row}/>
      </Notice>)}
  </>
}

const imports = {
  available: '本机已导入', 'not-imported': '本机未导入',
  'path-unavailable': '本机路径不可用', 'identity-conflict': '身份冲突',
}
const comparisons = {
  same: '历史一致', 'local-ahead': '本地领先待同步', 'remote-ahead': '在线领先', diverged: '历史已分叉',
}

function Comparison({pair, project}: {pair: Pairing; project?: ProjectView}) {
  return <div class="row">
    <strong>{imports[pair.status]}</strong>
    {pair.comparison && <span>{comparisons[pair.comparison]}</span>}
    {pair.revision != null && <small>本机 revision {pair.revision}</small>}
    {project && <small>在线 revision {project.revision}</small>}
    {pair.reason && <small>{pair.reason}</small>}
  </div>
}

interface ViewProps {session: DeviceSession; state: DeviceState; initialHash?: string}

function search(hash = globalThis.location?.hash ?? '') {
  return parseRoute(hash).query.get('q') ?? ''
}

function OnlineProjects({session, state, initialHash}: ViewProps) {
  const [query, setQuery] = useState(() => search(initialHash))
  useEffect(() => {
    const reset = () => setQuery(search())
    window.addEventListener('hashchange', reset)
    return () => window.removeEventListener('hashchange', reset)
  }, [])
  const {online, loading, discovery, result} = state
  const projects = new Map(result?.data.filter(p => p.source.origin === 'github').map(p => [p.source.locator, p]))
  const sources = new Map(result?.sources.filter(s => s.source.origin === 'github').map(s => [s.source.locator, s]))
  const term = query.trim().toLowerCase()
  const rows = discovery?.rows.filter(row =>
    [row.full_name, row.display_name, row.project_id].some(text => text?.toLowerCase().includes(term)))
  return <section class="card stack">
    <div class="spread">
      <h2>GitHub 管理仓库</h2>
      <button class={online ? '' : 'primary'} disabled={loading && !online} onClick={() => {
        void session.refresh(!online)
        if (online) location.hash = '/local'
      }}>
        {online ? '仅浏览本机' : '加载在线项目'}
      </button>
    </div>
    <p class="muted">通过本机已有 GitHub 凭据读取可见的 RumSDLC_ 仓库。浏览不会导入项目或执行同步。</p>
    {discovery && <>
      <div class="spread">
        <strong>@{discovery.account.login} · {discovery.rows.length} 个仓库</strong>
        <input type="search" aria-label="搜索在线仓库" placeholder="搜索在线仓库"
          value={query} onInput={event => setQuery(event.currentTarget.value)}/>
      </div>
      {!rows?.length && <p>暂无匹配仓库</p>}
      {rows?.map(row => {
        const project = projects.get(row.full_name)
        const source = sources.get(row.full_name)
        const pair = project ? session.local.remote.pairing(project) : row.ref && row.local
        const pending = row.ref && !source && loading
        return <section key={row.full_name}>
          <div class="spread">
            <h3>{project ? <a href={projectURL(project)}>{project.project.name} →</a> : row.display_name}</h3>
            <Status value={row.manifest_status}/>
          </div>
          <p class="muted">{row.full_name} · {row.branch} · {row.private ? '私有' : '公开'}{row.archived && ' · 已归档'}</p>
          {pair && <Comparison pair={pair} project={project}/>}
          {!project && <p role="status">{pending ? '读取中' : row.error?.message ?? source?.error ?? '快照不可用'}</p>}
        </section>
      })}
    </>}
  </section>
}

export function DevicePage({session, state, initialHash}: ViewProps) {
  const {device, rows, result} = state
  const locals = new Map(rows.map(row => [row.project_id, row]))
  const paired = new Map(result?.data.filter(p =>
    p.source.origin === 'github' && session.local.remote.pairing(p).status === 'available'
  ).map(p => [p.source.projectId, p]))
  function info(project: ProjectView) {
    if (project.source.origin === 'local') {
      const row = locals.get(project.source.projectId)
      const remote = paired.get(project.source.projectId)
      return <>
        {row && <LocalInfo row={row}/>}
        {remote && remote.manifest.genesis === project.manifest.genesis &&
          <a href={projectURL(remote)}>查看在线版本 · revision {remote.revision} →</a>}
      </>
    }
    const pair = session.local.remote.pairing(project)
    const local = pair.status === 'available' && result?.data.find(p =>
      p.source.origin === 'local' && p.source.projectId === project.source.projectId &&
      p.manifest.genesis === project.manifest.genesis)
    return <div>
      <Comparison pair={pair} project={project}/>
      {local && (local.revision === pair.revision
        ? <a href={projectURL(local)}>查看本机版本 →</a>
        : <Notice>读取期间本机版本发生变化，请刷新后核对。</Notice>)}
    </div>
  }
  return <App mode="local" client={session.client} initialHash={initialHash}
    result={result} loading={state.loading} error={state.error}
    onRefresh={() => session.refresh(state.online)}
    account={<small>{device ? 'RumSDLC ' + device.version + ' · Core ' + device.core_version : '本机只读服务'}
      {device?.account?.login && ' · 设备 @' + device.account.login}</small>}
    localInfo={<Registry rows={rows}/>}
    sources={<OnlineProjects key={state.discovery?.account.id} session={session} state={state} initialHash={initialHash}/>}
    projectInfo={info} projectSearchText={p => {
      const row = locals.get(p.source.projectId)
      return row ? [row.path, ...row.code_paths].join(' ') : ''
    }}/>
}
