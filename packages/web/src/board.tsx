import type { ComponentChildren } from 'preact'
import type { ProjectView } from '@rumsdlc/sdk'
import { activePlans, CurrentPlans } from './progress.js'
import { projectURL, type Route } from './router.js'
import { TopicExplorer } from './topics.js'
import { Icon, label, SourceVersion, Status } from './ui.js'

export function SourceDetails({project, info}: {project: ProjectView; info?: ComponentChildren}) {
  return <details class="source-details">
    <summary>来源与版本</summary>
    <SourceVersion project={project}/>
    {info}
  </details>
}

export function Board({projects, route, projectInfo}: {
  projects: ProjectView[]
  route: Route
  projectInfo?: (project: ProjectView) => ComponentChildren
}) {
  return <div class="board">
    <TopicExplorer projects={projects} route={route}/>
    <aside class="card timeline">
      <h2 class="panel-heading"><Icon name="chart"/>项目进展</h2>
      <div class="timeline-projects">
        {projects.map(project =>
          <section key={projectURL(project)}>
            <div class="spread">
              <a class="project-name" href={projectURL(project)}>{project.project.name}</a>
              {project.status === 'fresh' ? <small>{label(project.source.origin)}</small> : <Status value={project.status}/>}
            </div>
            <CurrentPlans project={project} plans={activePlans(project)} compact/>
            <SourceDetails project={project} info={projectInfo?.(project)}/>
          </section>
        )}
      </div>
    </aside>
  </div>
}
