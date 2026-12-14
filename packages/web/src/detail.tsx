import { documentPath, type ProjectView, type Task, type Topic } from '@rumsdlc/sdk'
import { Document } from './document.js'
import { projectURL, returnURL, type Route, withQuery } from './router.js'
import { CollapsibleContent, Copy, Disclosure, label, Notice, Records, Status } from './ui.js'

const tabs = {
  context: '概述', prd: '需求', design: '设计', acceptance: '验收',
  tasks: '活动', history: '历史与交付',
}

function FrozenResult({project, topic, id}: {project: ProjectView; topic: Topic; id: string}) {
  // Navigation hints do not establish the outcome. Read it from the frozen round.
  const round = project.iterations.find(it => it.id === id && it.status === 'closed')
  const result = round && project.iteration(id).rows.find(item => item.id === topic.id)
  return <Notice>
    {result?.disposition
      ? <>
        <strong>{id} 结束时 · {label(result.disposition)}</strong>
        <CollapsibleContent compact>{result.note}</CollapsibleContent>
      </>
      : '未找到对应冻结结果。'}
    以下展示当前需求信息与正文。
  </Notice>
}

function Activity({task, project}: {task: Task; project: ProjectView}) {
  return <Disclosure summary={<>
    <small>{task.id.split('/').pop()} · {label(task.kind)}</small> {task.name} <Status value={task.status}/>
  </>}>
    {task.result && <CollapsibleContent compact>{task.result}</CollapsibleContent>}
    {task.destination && <p>后续去向 · {task.destination}</p>}
    <Document project={project} path={documentPath('tasks', task.id)}/>
  </Disclosure>
}

export function Detail({project, route}: {project: ProjectView; route: Route}) {
  const topic = project.topic(route.topicId!)
  if (!topic) return <Notice>当前项目中找不到这个需求。</Notice>
  const {tasks, history} = project.detail(topic.id)
  const rel = topic.closure?.memberships ?? topic.relations
  const requested = route.query.get('tab') || ''
  const tab = Object.hasOwn(tabs, requested) ? requested : 'context'
  const historical = route.query.get('history_workset')
  return <>
    <div class="spread">
      <a href={returnURL(route, project)}>← 返回列表</a>
      <Copy value={project.project.name + ' · ' + topic.short_id + ' (' + topic.id + ')'}
        label="复制项目与编号"/>
    </div>
    <section key={topic.id} class="card stack">
      <h2>{topic.short_id} · {topic.name}</h2>
      <div class="row">
        <Status value={topic.status}/>
        <span class="priority" data-priority={topic.priority}>优先级 {topic.priority || '未设置'}</span>
        {topic.closure?.memberships && <small>关闭时归属</small>}
        {rel.milestone_id
          ? <a href={projectURL(project, 'milestones', {selected: rel.milestone_id})}>{rel.milestone_id}</a>
          : '未分配阶段'}
        {rel.workset_id && <a href={rel.workset_id === project.pool.id ? projectURL(project, 'pool')
          : projectURL(project, 'iterations', {selected: rel.workset_id})}>{rel.workset_id}</a>}
        <span>开发线 · {rel.line_id}</span>
      </div>
      {topic.dependencies.length > 0 && <div class="row">
        <span>前置需求</span>
        {topic.dependencies.map(id =>
          <a href={projectURL(project, 'topics', {}, id)}>{project.topic(id)?.short_id ?? id}</a>
        )}
      </div>}
      {historical && <FrozenResult project={project} topic={topic} id={historical}/>}
      <nav class="tabs" aria-label="需求详情">
        {Object.entries(tabs).map(([key, name]) =>
          <a key={key} aria-current={tab === key ? 'page' : undefined}
            href={withQuery(route, {tab: key})}>{name}</a>
        )}
      </nav>
      {tab === 'tasks' ? <>
        <p class="muted">活动完成仅代表本次工作结束，验收和交付以实际记录为准。</p>
        {tasks.length === 0 && <p>尚无活动</p>}
        {tasks.map(task => <Activity key={task.id} task={task} project={project}/>)}
      </> : tab === 'history' ? <>
        <h3>交付与结束记录</h3>
        {topic.closure ? <Records data={topic.closure}/> : <p class="muted">此需求尚未结束。</p>}
        <h3>变更历史</h3>
        {history.map(({date, revision, action, reason, evidence, decision, changes}) =>
          <Disclosure key={revision} summary={<><time>{date}</time> · {action} · revision {revision}</>}>
            <Records data={{reason, evidence, decision, changes}}/>
          </Disclosure>)}
      </> : <Document project={project} path={documentPath('topics', topic.id, tab)}/>}
    </section>
  </>
}
