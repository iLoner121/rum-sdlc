import { documentPath, type IterationProgress, type ProjectView } from '@rumsdlc/sdk'
import { Document } from './document.js'
import { projectURL, type Route } from './router.js'
import { TopicPreviewList } from './topics.js'
import { Disclosure, Notice, Records, Status } from './ui.js'

interface Props { project: ProjectView; route: Route }

function Progress({progress}: {progress: IterationProgress}) {
  const {closed_in_round_count: ended = 0, current_queue_count: current = 0, total} = progress
  return <div class="progress">
    <small class="spread"><span>当前排队 {current}</span><span>本轮已结束 {ended} / {total}</span></small>
    <progress aria-label="本轮已结束占比" max={total || 1} value={ended}/>
  </div>
}

function allURL(project: ProjectView, id: string, iteration: boolean, basis = 'scope') {
  return projectURL(project, 'topics', iteration
    ? {scope: 'iteration', workset_id: id, basis}
    : {scope: 'all', milestone_id: id})
}

export function Overview({project, route}: Props) {
  const milestones = project.milestones.filter(m => m.status === 'active')
  const rounds = project.iterations.filter(i => i.status === 'active')
    .map(i => ({...i, progress: project.iteration(i.id)}))
  // One queue, with current iteration order first and no duplicate milestone entries.
  const ids = new Set<string>()
  for (const {progress} of rounds) {
    for (const row of progress.rows) if (row.participation === 'current') ids.add(row.id)
  }
  for (const milestone of milestones) {
    for (const row of project.members(milestone.id)) if (row.status !== 'closed') ids.add(row.id)
  }
  const rows = Array.from(ids, id => project.topic(id)!)
  return <>
    <section class="card stack">
      <h2>项目说明</h2>
      <Document project={project} path={documentPath('project', project.project.id)}/>
    </section>
    {(milestones.length > 0 || rounds.length > 0) && <section class="card stack" aria-label="当前计划">
      {milestones.map(({id, name}) => <div class="row" key={id}>
        <small>当前里程碑</small>
        <a href={projectURL(project, 'milestones', {selected: id})}>{id} · {name}</a>
      </div>)}
      {rounds.map(({id, name, progress}) => <div key={id}>
        <div class="row">
          <small>当前迭代</small>
          <a href={projectURL(project, 'iterations', {selected: id})}>{id} · {name}</a>
        </div>
        <Progress progress={progress}/>
      </div>)}
    </section>}
    <section class="card preview">
      <div class="spread">
        <h3>需求速览</h3>
        <a href={projectURL(project, 'topics')}>查看全部 →</a>
      </div>
      <TopicPreviewList route={route} rows={rows} limit={5}/>
    </section>
  </>
}

function RoundMembers({project, route, id}: Props & {id: string}) {
  const progress = project.iteration(id)
  const {basis, rows} = progress
  if (basis === 'draft-proposal') return <>
    <small>草案提议</small>
    <TopicPreviewList route={route} rows={rows} limit={6}/>
  </>
  if (basis === 'historical-results') return <>
    <small>本轮冻结结果</small>
    <TopicPreviewList route={route} rows={rows} historical={id} limit={6}/>
  </>
  const current = rows.filter(t => t.participation === 'current')
  const ended = rows.filter(t => t.participation === 'completed-in-round')
  const preview = [...current.slice(0, 3), ...ended.slice(0, 3)]
  return <>
    <Progress progress={progress}/>
    <TopicPreviewList route={route} rows={preview}/>
    <div class="row">
      <a href={allURL(project, id, true, 'current')}>查看当前排队 →</a>
      <a href={allURL(project, id, true, 'history')}>全部参与（含移出） →</a>
    </div>
  </>
}

export function Planning({project, route}: Props) {
  const iteration = route.page === 'iterations'
  const page = iteration ? 'iterations' : 'milestones'
  const list = project[page]
  const selected = route.query.get('selected')
  const item = selected ? list.find(item => item.id === selected)
    : list.find(item => item.status === 'active') ?? list[0]
  if (!list.length) return <p class="muted">尚无{iteration ? '迭代' : '里程碑'}</p>
  return <div class="planning">
    <nav aria-label={iteration ? '迭代列表' : '里程碑列表'} class="plans">
      {list.map(plan =>
        <a key={plan.id} href={projectURL(project, page, {selected: plan.id})}
          aria-current={item?.id === plan.id ? 'page' : undefined}>
          <span class="spread"><small>{plan.id}</small><Status value={plan.status}/></span>
          <strong>{plan.name}</strong>
        </a>
      )}
    </nav>
    {item ? <section key={item.id} class="card stack">
      <div class="spread">
        <h2>{item.id} · {item.name}</h2>
        <Status value={item.status}/>
      </div>
      <section aria-label="目标与说明">
        <Document project={project} path={documentPath(iteration ? 'worksets' : 'milestones', item.id)}/>
      </section>
      {item.closure && <Disclosure summary="结项记录">
        <Records data={item.closure}/>
      </Disclosure>}
      <section class="preview">
        <div class="spread">
          <h3>需求速览</h3>
          <a href={allURL(project, item.id, iteration)}>查看全部 →</a>
        </div>
        {iteration ? <RoundMembers project={project} route={route} id={item.id}/> :
          <TopicPreviewList route={route} rows={project.members(item.id)} limit={6}/>}
      </section>
    </section> : <Notice>未找到所选规划，请重新选择。</Notice>}
  </div>
}
