import type { ComponentChildren } from 'preact'
import { useEffect, useErrorBoundary } from 'preact/hooks'
import type { MultiSourceResult, ProjectView, RumClient } from '@rumsdlc/sdk'
import { Detail } from './detail.js'
import { Reader } from './document.js'
import { useRoute } from './navigation.js'
import { ActivePlans, Overview, Planning } from './planning.js'
import { labels, locate, projectPages, projectURL, type Route } from './router.js'
import { Search, TopicExplorer } from './topics.js'
import { label, Notice, SourceSyncBanner, SourceVersion } from './ui.js'

export interface AppProps {
  mode: 'local' | 'pages'
  result?: MultiSourceResult<ProjectView[]>
  client: RumClient
  loading?: boolean
  error?: string
  onRefresh: () => void
  account?: ComponentChildren
  sources?: ComponentChildren
  localInfo?: ComponentChildren
  projectInfo?: (project: ProjectView) => ComponentChildren
  projectSearchText?: (project: ProjectView) => string
  initialHash?: string
}

function Board({projects, route, projectInfo, projectSearchText}: {
  projects: ProjectView[]
  route: Route
} & Pick<AppProps, 'projectInfo' | 'projectSearchText'>) {
  const local = route.page === 'local'
  const query = route.query.get('q')?.trim().toLowerCase() || ''
  const selected = local ? projects.filter(project =>
    project.source.origin === 'local' &&
    [project.project.name, project.source.locator, project.project.id, projectSearchText?.(project)]
      .some(v => v?.toLowerCase().includes(query))
  ) : projects
  return <>
    {local && <Search route={route} placeholder="搜索项目或工程路径"/>}
    <div class="project-grid">
      {selected.map(project => {
        const url = projectURL(project)
        return <section key={url} class="card stack">
          <div class="spread">
            <h2><a href={url}>{project.project.name} ↗</a></h2>
            <small>{project.topic_counts.active} 进行中 · {project.topic_counts.review} 待评审</small>
          </div>
          <SourceVersion project={project}/>
          {projectInfo?.(project)}
          <ActivePlans project={project} route={route}/>
        </section>
      })}
    </div>
    {selected.length === 0 && <p class="muted">暂无匹配项目</p>}
    {!local && <TopicExplorer projects={projects} route={route}/>}
  </>
}

function ProjectPage({project, route}: {project: ProjectView; route: Route}) {
  const [error] = useErrorBoundary()
  if (error) return <Notice>项目数据暂时无法展示，请刷新或核对项目格式。</Notice>
  switch (route.page) {
    case 'milestones': case 'iterations': return <Planning project={project} route={route}/>
    case 'pool': case 'topics': return <TopicExplorer project={project} projects={[project]} route={route}/>
    case 'detail': return <Detail project={project} route={route}/>
    default: return <Overview project={project} route={route}/>
  }
}

function Sidebar({mode, route, project}: {mode: AppProps['mode']; route: Route; project?: ProjectView}) {
  const selected = route.page === 'detail' ? 'topics' : route.page
  return <aside class="sidebar">
    <a href="#/board" class="brand">
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="8" fill="currentColor"/>
        <path fill="none" stroke="white" stroke-width="3" d="M10 25V8h8a5 5 0 0 1 0 10h-8m7 0 6 7"/>
      </svg>
      RumSDLC
    </a>
    <nav aria-label="工作空间">
      <a href="#/board" aria-current={selected === 'board' ? 'page' : undefined}>项目看板</a>
      {mode === 'local' && <a href="#/local" aria-current={selected === 'local' ? 'page' : undefined}>本机项目</a>}
      <a href="#/cloud" aria-current={selected === 'cloud' ? 'page' : undefined}>在线项目</a>
    </nav>
    {project && <>
      <div class="identity">
        <small>{label(project.source.origin)} · {project.source.locator}</small>
        <strong>{project.project.name}</strong>
      </div>
      <nav aria-label="项目导航">
        {(Object.keys(projectPages) as (keyof typeof projectPages)[]).map(page =>
          <a key={page} href={projectURL(project, page)}
            aria-current={selected === page ? 'page' : undefined}>{projectPages[page]}</a>
        )}
      </nav>
    </>}
    <small class="mode">{mode === 'local' ? '本机服务' : 'GitHub Pages'} · 只读浏览</small>
  </aside>
}

export function App(props: AppProps) {
  const {mode, client, result, sources, projectInfo, loading, error} = props
  const route = useRoute(props.initialHash)
  const projects = result?.data ?? []
  const project = locate(projects, route)
  const title = project && route.page === 'overview' ? project.project.name : labels[route.page]
  useEffect(() => {
    document.title = [title, project && route.page !== 'overview' && project.project.name, 'RumSDLC']
      .filter(Boolean).join(' · ')
  }, [project, title, route.page])
  function content() {
    if (route.page === 'cloud' || (!projects.length && mode === 'pages')) return sources
    if (!projects.length) {
      return !loading && <p class="muted">暂无可读取的项目。<a href="#/cloud">浏览在线项目</a></p>
    }
    if (!route.locator) {
      return <Board projects={projects} route={route} projectInfo={projectInfo} projectSearchText={props.projectSearchText}/>
    }
    if (!project) return <Notice>当前来源无法定位此项目。<a href="#/board">返回项目看板</a></Notice>
    return <>
      <SourceVersion project={project}/>
      {projectInfo?.(project)}
      <ProjectPage key={projectURL(project) + project.revision + route.page} project={project} route={route}/>
    </>
  }
  return <div class="shell">
    <Sidebar mode={mode} route={route} project={project}/>
    <main tabIndex={-1}>
      <header class="spread">
        <h1>{title}</h1>
        <div class="row">
          {props.account}
          {(!!result || !!props.account) && <button disabled={loading} onClick={props.onRefresh}>刷新</button>}
        </div>
      </header>
      {error && <Notice>{error}</Notice>}
      {loading && <p role="status" class="muted">正在读取项目…</p>}
      {result && <SourceSyncBanner result={result}/>}
      {mode === 'local' && route.page === 'local' && props.localInfo}
      <Reader.Provider value={client}>{content()}</Reader.Provider>
    </main>
  </div>
}
