const files = new Map([
  ['description', 'DESCRIPTION'], ['context', 'TASK_CONTEXT'], ['design', 'DESIGN'],
  ['prd', 'PRD'], ['acceptance', 'acceptance'],
])

/** Resource paths are decoded once and always relative to the repository root. */
export function isDocumentPath(path: string): boolean {
  return path.startsWith('documents/') && /\.md$/i.test(path)
    && !/[\\:%?#\p{Cc}]/u.test(path)
    && path.split('/').every(part => part && !['.', '..', '.git', '.workflow.lock', '__pycache__'].includes(part))
}

export function documentPath(table: string, id: string, field = 'description'): string {
  if (table === 'tasks' && field === 'description' && /^T-\d{8}-[a-f\d]{8}\/t\d{3,}$/.test(id)) {
    return 'documents/topics/' + id.replace('/', '/tasks/') + '.md'
  }
  const file = files.get(field)
  const path = `documents/${table}/${id}/${file}.md`
  if (!file || !(table === 'topics' || (field === 'description' && ['project', 'lines', 'milestones', 'worksets'].includes(table)))
    || id.includes('/') || !isDocumentPath(path)) {
    throw new Error('Invalid document identity')
  }
  return path
}

export function resolveDocumentLink(basePath: string, href: string): { path: string; anchor: string } | null {
  if (!isDocumentPath(basePath) || !href) return null
  const split = href.indexOf('#')
  try {
    const anchor = split < 0 ? '' : decodeURIComponent(href.slice(split + 1))
    if (split === 0) return { path: basePath, anchor }
    const relative = decodeURIComponent(split < 0 ? href : href.slice(0, split))
    if (!/\.md$/i.test(relative) || relative.startsWith('/') || /[\\:%?#\p{Cc}]/u.test(relative)) return null
    const parts = basePath.split('/').slice(0, -1)
    for (const part of relative.split('/')) {
      if (part === '..') {
        if (parts.length === 1) return null
        parts.pop()
      } else if (part && part !== '.') parts.push(part)
    }
    const path = parts.join('/')
    return isDocumentPath(path) ? { path, anchor } : null
  } catch {
    return null // Malformed URL escapes.
  }
}
