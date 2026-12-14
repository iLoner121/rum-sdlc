import type { ComponentChildren } from 'preact'
import { useEffect, useErrorBoundary } from 'preact/hooks'
import type { MultiSourceResult, ProjectView, RumClient } from '@rumsdlc/sdk'
import { Board, SourceDetails } from './board.js'
import { Detail } from './detail.js'
import { Reader } from './document.js'
import { useRoute } from './navigation.js'
import { Overview, Planning } from './planning.js'
import { labels, locate, projectPages, projectURL, type Route } from './router.js'
import { Search, TopicExplorer } from './topics.js'
import { Icon, label, Notice, SourceSyncBanner } from './ui.js'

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

function Directory({projects, route, projectInfo, projectSearchText, localInfo}: {
  projects: ProjectView[]
  route: Route
} & Pick<AppProps, 'projectInfo' | 'projectSearchText' | 'localInfo'>) {
  const query = route.query.get('q')?.trim().toLowerCase() ?? ''
  const local = projects.filter(project => project.source.origin === 'local')
  const selected = local.filter(p => [p.project.name, p.source.locator, projectSearchText?.(p)]
    .some(text => text?.toLowerCase().includes(query)))
  return <section class="card directory">
    <div class="spread panel-heading">
      <h2><Icon name="folder"/>工程目录 <span class="count">{selected.length}</span></h2>
      <Search route={route} placeholder="搜索项目或路径"/>
    </div>
    {localInfo}
    <ul>
      {selected.map(p => <li key={p.project.id}>
        <a class="directory-name" href={projectURL(p)}>
          <span class="folder"><Icon name="folder"/></span>
          {p.project.name}
          <Icon name="next"/>
        </a>
        {projectInfo?.(p)}
      </li>)}
    </ul>
    {!selected.length && <p class="empty">{query ? '没有匹配的本机项目' : '暂无可读取的本机项目'}</p>}
  </section>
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

function Workspace({mode, route, account}: Pick<AppProps, 'mode' | 'account'> & {route: Route}) {
  return <header class="masthead">
    <div class="wrap">
      <a href="#/board" class="brand"><img width="28" height="28" src="./icon.svg" alt=""/>RumSDLC</a>
      <nav aria-label="工作空间">
        {(['board', 'local', 'cloud'] as const).map(page =>
          (mode === 'local' || page !== 'local') &&
          <a key={page} href={'#/' + page} aria-current={route.page === page ? 'page' : undefined}>
            <Icon name={page}/>{labels[page]}
          </a>
        )}
      </nav>
      <div class="account">{account || <small>GitHub Pages · 只读</small>}</div>
    </div>
  </header>
}

function ProjectNavigation({project, route}: {project: ProjectView; route: Route}) {
  const selected = route.page === 'detail' ? 'topics' : route.page
  return <nav class="tabs project-nav" aria-label="项目导航">
    {(Object.keys(projectPages) as (keyof typeof projectPages)[]).map(page =>
      <a key={page} href={projectURL(project, page)}
        aria-current={selected === page ? 'page' : undefined}>{projectPages[page]}</a>
    )}
  </nav>
}

export function App(props: AppProps) {
  const {mode, client, result, sources, projectInfo, loading, error} = props
  const route = useRoute(props.initialHash)
  const projects = result?.data ?? []
  const project = locate(projects, route)
  const directory = mode === 'local' && route.page === 'local'
  const connecting = mode === 'pages' && !props.account && !projects.length
  const title = project && route.page === 'overview' ? project.project.name : labels[route.page]
  useEffect(() => {
    document.title = [title, project && route.page !== 'overview' && project.project.name, 'RumSDLC']
      .filter(Boolean).join(' · ')
  }, [project, title, route.page])

  function content() {
    if (directory) return <Directory projects={projects} route={route} localInfo={props.localInfo}
      projectInfo={projectInfo} projectSearchText={props.projectSearchText}/>
    if (route.page === 'cloud' || (!projects.length && mode === 'pages')) return sources
    if (!projects.length) {
      return !loading && <p class="card empty">暂无可读取的项目。<a href="#/cloud">浏览在线项目</a></p>
    }
    if (!route.locator) return <Board projects={projects} route={route} projectInfo={projectInfo}/>
    if (!project) return <Notice>当前来源无法定位此项目。<a href="#/board">返回项目看板</a></Notice>
    return <ProjectPage key={projectURL(project) + project.revision + route.page} project={project} route={route}/>
  }
  return <>
    <Workspace mode={mode} route={route} account={props.account}/>
    <main class="wrap stack" data-page={route.page} tabIndex={-1}>
      {!connecting && <header class="page-heading">
        <div class="spread">
          <div class="row">
            <h1>{project?.project.name ?? title}</h1>
            {project && <small class="origin">{label(project.source.origin)}</small>}
          </div>
          <div class="row tools">
            {result && !directory && route.page === 'board' && result.coverage.fresh === result.coverage.total &&
              <SourceSyncBanner result={result}/>}
            {(!!result || !!props.account) &&
              <button disabled={loading} onClick={props.onRefresh}><Icon name="refresh"/>刷新</button>}
          </div>
        </div>
        {project && <ProjectNavigation route={route} project={project}/>}
      </header>}
      {error && <Notice>{error}</Notice>}
      {loading && <p role="status" class="muted">正在读取项目…</p>}
      {result && !directory && result.coverage.fresh !== result.coverage.total && <SourceSyncBanner result={result}/>}
      <Reader.Provider value={client}>{content()}</Reader.Provider>
      {project && <SourceDetails key={projectURL(project)} project={project} info={projectInfo?.(project)}/>}
    </main>
  </>
}
