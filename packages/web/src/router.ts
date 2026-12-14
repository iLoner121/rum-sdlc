import type { ProjectView } from '@rumsdlc/sdk'

export const projectPages = {
  overview: '项目概览',
  milestones: '里程碑',
  iterations: '迭代',
  pool: '需求池',
  topics: '需求',
}
export const labels = {
  board: '项目看板',
  local: '本机项目',
  cloud: '在线项目',
  ...projectPages,
  detail: '需求详情',
}
type Page = keyof typeof labels
type ProjectPage = keyof typeof projectPages
type Parameters = Record<string, string | number | undefined>
type Project = Pick<ProjectView, 'source'>

export interface Route {
  hash: string
  page: Page
  query: URLSearchParams
  locator?: string
  topicId?: string
}

function patch(query: URLSearchParams, changes: Parameters) {
  const next = new URLSearchParams(query)
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined || value === '') next.delete(key)
    else next.set(key, String(value))
  }
  const queryString = next.toString()
  return queryString ? '?' + queryString : ''
}

export function withQuery(route: Route, changes: Parameters) {
  return route.hash.split('?')[0] + patch(route.query, changes)
}

export function projectURL(
  {source}: Project, page: ProjectPage = 'overview',
  query: URLSearchParams | Parameters = {}, topicId?: string,
) {
  const path = topicId ? 'topics/' + encodeURIComponent(topicId) : page
  const args = query instanceof URLSearchParams ? Object.fromEntries(query) : query
  return '#/projects/' + encodeURIComponent(source.locator) + '/' + path +
    patch(new URLSearchParams(), {...args, origin: source.origin, projectId: source.projectId})
}

export function parseRoute(hash: string): Route {
  const fallback: Route = {page: 'board', hash: '#/board', query: new URLSearchParams()}
  if (/^#[^/]/.test(hash)) hash = '#/' + hash.slice(1)
  const [path] = hash.split('?')
  const query = new URLSearchParams(hash.slice(path.length + 1))
  if (!hash.startsWith('#/')) return fallback
  let parts: string[]
  try {
    parts = path.slice(2).split('/').map(decodeURIComponent)
  } catch {
    return fallback
  }
  const [section, locator, page = 'overview', topicId] = parts
  if (section === 'projects' && locator && Object.hasOwn(projectPages, page)) {
    if (parts.length === 4 && page === 'topics' && topicId) {
      return {hash, query, page: 'detail', locator, topicId}
    }
    if (parts.length <= 3) return {hash, query, page: page as ProjectPage, locator}
  }
  if (parts.length === 1 && ['board', 'local', 'cloud'].includes(section)) {
    return {hash, query, page: section as Page}
  }
  return fallback
}

export function locate<T extends Project>(projects: T[], {locator, query}: Route) {
  const origin = query.get('origin')
  const projectId = query.get('projectId')
  const matches = projects.filter(({source}) => {
    // Before dual mode, project routes were keyed by local Project ID only.
    if (!origin && !projectId) {
      return source.origin === 'local' ? source.projectId === locator
        : source.origin === 'github' && source.locator === locator
    }
    return source.origin === origin && source.projectId === projectId && source.locator === locator
  })
  return matches.length === 1 ? matches[0] : undefined
}

export function returnURL(route: Route, project: Project) {
  const value = route.query.get('from')
  if (value) {
    const from = parseRoute(value)
    if (value === from.hash && from.page !== 'detail' && (!from.locator || locate([project], from))) {
      return value
    }
  }
  return projectURL(project, 'topics')
}
