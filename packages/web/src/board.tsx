import type { ComponentChildren } from 'preact'
import type { ProjectView } from '@rumsdlc/sdk'
import { projectURL, type Route } from './router.js'
import { TopicExplorer } from './topics.js'
import { label, SourceVersion, Status } from './ui.js'

export function SourceDetails({project, info}: {project: ProjectView; info?: ComponentChildren}) {
  return <details class="source-details">
    <summary>来源与版本</summary>
    <SourceVersion project={project}/>
    {info}
  </details>
}

function Timeline({project}: {project: ProjectView}) {
  const milestones = project.milestones.filter(m => m.status === 'active')
  const rounds = project.iterations.filter(i => i.status === 'active')
  return <>
    {milestones.map(m =>
      <a key={m.id} class="milestone" aria-label={'当前里程碑 ' + m.name}
        href={projectURL(project, 'milestones', {selected: m.id})}>
        <span>{m.id}</span>{m.name}
      </a>
    )}
    {rounds.map(i => {
      const {total, closed_in_round_count: ended = 0} = project.iteration(i.id)
      return <a class="round" key={i.id} aria-label={'当前迭代 ' + i.name + '，已结束 ' + ended + ' / ' + total}
        href={projectURL(project, 'iterations', {selected: i.id})}>
        <span>{i.id}</span>
        <progress aria-label="迭代进度" value={ended} max={total || 1}/>
        <span>{ended} / {total}</span>
      </a>
    })}
    {!milestones.length && !rounds.length && <small>暂无进行中的计划</small>}
  </>
}

export function Board({projects, route, projectInfo}: {
  projects: ProjectView[]
  route: Route
  projectInfo?: (project: ProjectView) => ComponentChildren
}) {
  return <div class="board">
    <TopicExplorer projects={projects} route={route}/>
    <aside class="card timeline">
      <h2>项目进展</h2>
      {projects.map(project =>
        <section key={projectURL(project)}>
          <div class="spread">
            <a class="project-name" href={projectURL(project)}>{project.project.name}</a>
            {project.status === 'fresh' ? <small>{label(project.source.origin)}</small> : <Status value={project.status}/>}
          </div>
          <Timeline project={project}/>
          <SourceDetails project={project} info={projectInfo?.(project)}/>
        </section>
      )}
    </aside>
  </div>
}
