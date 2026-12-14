import {
  documentPath, filterTopics, type ProjectView, type Topic, type TopicFilter,
} from '@rumsdlc/sdk'
import { Document } from './document.js'
import { projectURL, withQuery, type Route } from './router.js'
import { CollapsibleContent, Disclosure, Icon, label, Notice, states, Status } from './ui.js'

interface PreviewProps {
  rows: Topic[]
  route: Route
  historical?: string
  sources?: Map<string, string>
  limit?: number
}

export function TopicPreviewList({rows, route, historical, sources, limit}: PreviewProps) {
  if (!rows.length) return <p class="empty">暂无匹配需求</p>
  return <ul class="topic-list">
    {rows.slice(0, limit).map(topic => {
      const {id, name, short_id, disposition, participation} = topic
      const rel = topic.closure?.memberships ?? topic.relations
      const href = projectURL(topic, 'topics', {from: route.hash, history_workset: historical}, id)
      return <li key={href}>
        <a class="topic-row" href={href}>
          <span class="topic-id">{short_id}</span>
          <span class="topic-title">
            <strong>{name}</strong>
            {sources ? <small>
              <span>{sources.get(projectURL(topic))}</span>
              <time>{topic.updatedAt}</time>
            </small> : !historical && (participation || !limit) && <small>
              {participation && <span>{label(participation)}</span>}
              {!limit && <>
                {topic.closure?.memberships && <span>关闭时归属</span>}
                {rel.milestone_id && <span>{rel.milestone_id}</span>}
                {rel.workset_id && <span>{rel.workset_id}</span>}
                <span>{rel.line_id}</span>
              </>}
            </small>}
          </span>
          <span class="row topic-state">
            {!historical && topic.priority && <span class="priority" data-priority={topic.priority}>
              {topic.priority}
            </span>}
            <Status value={historical ? disposition || '未知结果' : topic.status}/>
          </span>
        </a>
        {historical && topic.note && <CollapsibleContent compact>{topic.note}</CollapsibleContent>}
      </li>
    })}
  </ul>
}

export function Search({route, placeholder}: {route: Route; placeholder: string}) {
  const value = route.query.get('q') || ''
  return <form class="search" role="search" onSubmit={event => {
    event.preventDefault()
    const term = String(new FormData(event.currentTarget).get('q') ?? '').trim()
    location.hash = withQuery(route, {q: term, offset: undefined, revision: undefined})
  }}>
    <input key={value} type="search" name="q" aria-label={placeholder}
      placeholder={placeholder} defaultValue={value}/>
    <button type="submit" aria-label="搜索"><Icon name="search"/></button>
  </form>
}

type Options = Record<string, string>

function chooser(route: Route) {
  const query = route.query
  return function choose(key: string, title: string, options: Options, defaultValue = '', reset: string[] = []) {
    function update(value: string) {
      location.hash = withQuery(route, {
        ...Object.fromEntries(reset.map(field => [field, undefined])),
        offset: undefined, revision: undefined, [key]: value,
      })
    }
    return <select aria-label={title} value={query.get(key) ?? defaultValue}
      onChange={event => update(event.currentTarget.value)}>
      {Object.entries(options).map(([value, name]) => <option value={value}>{name}</option>)}
    </select>
  }
}

function entityOptions(items: {id: string; name: string}[]) {
  return Object.fromEntries(items.map(item => [item.id, item.id + ' · ' + item.name]))
}

function pagination(query: URLSearchParams, count: number, stale: boolean) {
  const limit = query.get('limit') === '100' ? 100 : 30
  const offset = stale ? 0 : Number(query.get('offset'))
  const start = Number.isSafeInteger(offset) && offset > 0 && offset < count ? offset : 0
  return {start, limit, end: Math.min(count, start + limit)}
}

const filters = ['status', 'priority', 'milestone_id', 'line_id', 'basis']
const priorities = {'': '全部优先级', P0: 'P0', P1: 'P1', P2: 'P2', P3: 'P3', unset: '未设置'}
const sorts = {updated: '最近更新', priority: '优先级', number: '需求编号'}

const focus = 'active,review,blocked'

function QueueTabs({route, status, rows}: {route: Route; status: string; rows: Topic[]}) {
  return <nav class="queue-tabs" aria-label="工作队列">
    {Object.entries({[focus]: '待跟进', active: '进行中', review: '待评审', blocked: '受阻'}).map(([key, name]) =>
      <a key={key} href={withQuery(route, {status: key, offset: undefined})}
        aria-current={status === key ? 'page' : undefined}>
        {name}{key !== focus && <span class="count" data-state={key}>{rows.filter(row => row.status === key).length}</span>}
      </a>
    )}
  </nav>
}

function sourceLabels(projects: ProjectView[]) {
  const names = new Map<string, string>()
  for (const p of projects) {
    const same = projects.some(other => other !== p && other.project.name === p.project.name)
    const suffix = p.source.origin === 'local' ? label('local') : p.source.locator
    names.set(projectURL(p), same ? p.project.name + ' · ' + suffix : p.project.name)
  }
  return names
}

export function TopicExplorer({route, projects, project}: {
  route: Route; projects: ProjectView[]; project?: ProjectView
}) {
  const q = route.query
  const isPool = route.page === 'pool'
  const scope = isPool ? 'pool' : project ? q.get('scope') || 'all' : 'all'
  const iteration = scope === 'iteration'
  const basis = q.get('basis')
  const rounds = project?.iterations ?? []
  const round = q.has('workset_id') ? rounds.find(i => i.id === q.get('workset_id'))
    : rounds.find(i => i.status === 'active') ?? rounds[0]
  const part = round?.status === 'active' && (basis === 'history' || basis === 'current') ? basis : 'scope'
  const progress = iteration && round ? project?.iteration(round.id, part) : undefined
  const historical = progress?.basis === 'historical-results' ? round?.id : undefined
  const all = !project ? projects.flatMap(p => p.topics)
    : scope === 'pool' ? project.poolTopics()
    : iteration ? progress?.rows ?? [] : project.topics
  const status = q.get('status') ?? (project ? '' : focus)
  const sort = q.get('sort') ?? (project ? '' : 'updated')
  const filter: TopicFilter = {query: q.get('q') || ''}
  if (!historical) {
    if (status && status !== 'all') filter.status = status
    filter.priority = q.get('priority') || undefined
    filter.line_id = q.get('line_id') || undefined
    filter.milestone_id = q.get('milestone_id') || undefined
    if (sort === 'updated' || sort === 'priority' || sort === 'number') filter.sort = sort
  }
  let matches: Topic[], rows: Topic[]
  try {
    matches = project ? all : filterTopics(all, {...filter, status: undefined})
    rows = project ? filterTopics(all, filter) : filterTopics(matches, {status: filter.status})
  } catch {
    return <Notice>筛选条件无效。<a href={withQuery(route, {status: '', priority: '', offset: ''})}>重置筛选</a></Notice>
  }
  const stale = !!(project && q.has('revision') && Number(q.get('revision')) !== project.revision)
  const {start, end, limit} = pagination(q, rows.length, stale)
  const choose = chooser(route)
  function page(offset: number) {
    location.hash = withQuery(route, {offset, revision: project?.revision})
  }
  const advanced = !!(filter.priority || filter.line_id || filter.milestone_id ||
    (!project && ![focus, 'active', 'review', 'blocked'].includes(status)))
  return <section class="card stack explorer">
    <div class="spread panel-heading">
      <h2><Icon name="list"/>{!project ? '工作队列' : isPool ? '候选队列' : historical ? '本轮冻结结果' : '需求列表'}
        <span class="count">{rows.length}</span>
      </h2>
      <Search route={route} placeholder="搜索编号或名称"/>
    </div>
    {project && !isPool && <nav class="tabs" aria-label="需求范围">
      {Object.entries({all: '全部需求', iteration: '迭代', pool: '需求池'}).map(([value, name]) =>
        <a aria-current={scope === value ? 'page' : undefined}
          href={projectURL(project, 'topics', {scope: value, q: filter.query})}>{name}</a>
      )}
    </nav>}
    {iteration && project && (round
      ? <div class="row">
        {choose('workset_id', '指定迭代', entityOptions(project.iterations), round.id, filters)}
        {round.status === 'active' && choose('basis', '参与范围',
          {scope: '本轮范围', current: '当前排队', history: '全部参与（含移出）'}, 'scope')}
        {historical && <small class="muted">按结束记录展示，未应用当前状态筛选</small>}
        {round.status === 'draft' && <small class="muted">草案提议</small>}
      </div>
      : <Notice>找不到该迭代，请重新选择范围。</Notice>)}
    {!historical && <div class="filters">
      {!project && <QueueTabs route={route} status={status} rows={matches}/>}
      <details open={!!project || advanced}>
        <summary><Icon name="filters"/>筛选与排序</summary>
        <div class="toolbar">
          {choose('status', '需求状态', project ? {'': '全部状态', ...states} :
            {[focus]: '待跟进', all: '全部状态', ...states}, status)}
          {choose('priority', '需求优先级', priorities)}
          {project && choose('line_id', '开发线', {'': '全部开发线', ...entityOptions(project.lines)})}
          {project && !isPool &&
            choose('milestone_id', '里程碑', {'': '全部里程碑', ...entityOptions(project.milestones)})}
          {choose('sort', '排序方式', project ? {'': scope === 'all' ? '默认顺序' : '队列顺序', ...sorts} : sorts, sort)}
        </div>
      </details>
    </div>}
    {stale && <Notice>数据版本已变化，已回到第一页并保留筛选。</Notice>}
    <TopicPreviewList route={route} rows={rows.slice(start, end)} historical={historical}
      sources={project ? undefined : sourceLabels(projects)}/>
    {rows.length > 30 && <div class="row pager">
      {choose('limit', '每页条数', {'30': '30 / 页', '100': '100 / 页'}, '30')}
      <button disabled={!start} onClick={() => page(Math.max(0, start - limit))}>上一页</button>
      <span aria-live="polite">{start + 1}–{end} / {rows.length}</span>
      <button disabled={end === rows.length} onClick={() => page(end)}>下一页</button>
    </div>}
    {isPool && project && <Disclosure summary="候选说明">
      <Document project={project} path={documentPath('worksets', project.pool.id)}/>
    </Disclosure>}
  </section>
}
