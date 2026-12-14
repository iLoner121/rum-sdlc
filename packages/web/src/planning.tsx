import { documentPath, type IterationProgress, type ProjectView, type Topic } from '@rumsdlc/sdk'
import { Document } from './document.js'
import { projectURL, type Route } from './router.js'
import { TopicPreviewList } from './topics.js'
import { label, Notice, Records, Status } from './ui.js'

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

export function ActivePlans({project, route}: Props) {
  return <div class="active-plans">
    {(['milestones', 'iterations'] as const).map(page => {
      const iteration = page === 'iterations'
      const current = project[page].filter(item => item.status === 'active')
      const name = iteration ? '迭代' : '里程碑'
      return <section key={page}>
        <h3 class="eyebrow">当前{name}</h3>
        {!current.length && <a class="muted" href={projectURL(project, page)}>暂无活动{name} →</a>}
        {current.map(({id, name}) => {
          const progress = iteration ? project.iteration(id) : undefined
          const members = progress?.rows ?? project.members(id)
          const rows = members.filter(row => row.status !== 'closed')
          return <div class="stack" key={id}>
            <a class="plan-name" href={projectURL(project, page, {selected: id})}>
              <span>{id}</span> {name}
            </a>
            {progress && <Progress progress={progress}/>}
            {rows.length > 0 && <TopicPreviewList route={route} rows={rows} limit={3}/>}
            <a href={allURL(project, id, iteration)}>查看全部 {members.length} 项 →</a>
          </div>
        })}
      </section>
    })}
  </div>
}

export function Overview({project, route}: Props) {
  const counts = project.topic_counts
  return <>
    <section class="card stack">
      <div class="metrics">
        {['', 'active', 'review', 'closed'].map(status =>
          <a key={status} href={projectURL(project, 'topics', {status})}>
            <small>{status ? label(status) : '全部需求'}</small>
            <strong>{status ? counts[status] : project.topics.length}</strong>
          </a>)}
      </div>
      <div class="row">
        {Object.entries(counts).filter(([status, count]) => status !== 'total' && count > 0)
          .map(([status, count]) =>
            <a key={status} href={projectURL(project, 'topics', {status})}>
              <Status value={status}/> {count}
            </a>)}
        <a href={projectURL(project, 'pool')}>需求池 {project.poolTopics().length} →</a>
      </div>
      <ActivePlans project={project} route={route}/>
    </section>
    <section class="card stack">
      <h2>项目说明</h2>
      <Document project={project} path={documentPath('project', project.project.id)}/>
    </section>
  </>
}

function MemberGroup({title, rows, route, historical}: {
  title: string; rows: Topic[]; route: Route; historical?: string
}) {
  return <section>
    <h3>{title} · {rows.length}</h3>
    <TopicPreviewList route={route} rows={rows} historical={historical} limit={6}/>
  </section>
}

function RoundMembers({project, route, id}: Props & {id: string}) {
  const progress = project.iteration(id)
  const {basis, rows} = progress
  if (basis === 'draft-proposal') return <MemberGroup route={route} rows={rows} title="草案提议"/>
  if (basis === 'historical-results') {
    return <MemberGroup route={route} rows={rows} title="本轮冻结结果" historical={id}/>
  }
  return <>
    <Progress progress={progress}/>
    <MemberGroup title="当前排队" route={route} rows={rows.filter(t => t.participation === 'current')}/>
    <MemberGroup title="本轮已结束" route={route}
      rows={rows.filter(t => t.participation === 'completed-in-round')}/>
    <a href={allURL(project, id, true, 'history')}>全部参与（含移出） →</a>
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
      {iteration ? <RoundMembers project={project} route={route} id={item.id}/> :
        <MemberGroup title="关联需求" rows={project.members(item.id)} route={route}/>}
      <a href={allURL(project, item.id, iteration)}>查看全部 →</a>
      <h3>目标与说明</h3>
      <Document project={project} path={documentPath(iteration ? 'worksets' : 'milestones', item.id)}/>
      {item.closure && <section>
        <h3>结项记录</h3>
        <Records data={item.closure}/>
      </section>}
    </section> : <Notice>未找到所选规划，请重新选择。</Notice>}
  </div>
}
