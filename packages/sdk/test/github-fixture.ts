import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { RumClient } from '@rumsdlc/sdk'
import { GitHubProvider, IndexedCache, MemoryCache } from '@rumsdlc/sdk/github'

const { bundle } = JSON.parse(execFileSync('go', ['run', './golden'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8',
}))
export const state = JSON.stringify(bundle.state).padEnd(1_700_000, ' ')
export const hash = (n: number) => n.toString(16).padStart(40, '0')
export const refs = ['a', 'b'].map(name => ({ origin: 'github' as const, locator: 'org/rumSDLC_' + name }))
export const doc = 'documents/project/P-golden/DESCRIPTION.md'

export function github(cache = new MemoryCache() as MemoryCache | IndexedCache, id = 7) {
  const counters = { peak: 0, active: 0, commit: 1, state: 4, status: 200, missing: false, invalid: false }
  const paths: string[] = []
  const revoked: (string | undefined)[] = []
  const request: typeof fetch = async (url, init) => {
    const path = String(url).slice('https://api.github.com'.length)
    paths.push(path)
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer demo')
    counters.peak = Math.max(counters.peak, ++counters.active)
    try {
      await new Promise<void>(resolve => setTimeout(resolve, 1))
      if (path === '/user') return Response.json({ id, login: 'test' })
      if (path.startsWith('/user/repos?')) return Response.json(['RumSDLC_a','RumSDLC_b','other'].map((name, i) => ({
        id: i + 1, name, full_name: 'org/' + name,
      })))
      if (/^\/repos\/org\/[^/]+$/.test(path)) return Response.json({id: path.endsWith('_b') ? 2 : 1})
      if (path.includes('_b/') && counters.status !== 200) {
        if (counters.status === 408) return new Promise<Response>((_, reject) => {
          init!.signal!.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
        })
        return new Response(null, { status: counters.status, headers: counters.status === 429 ? { 'Retry-After': '5' } : {} })
      }
      if (path.endsWith('/commits?per_page=1')) {
        const etag = '"' + counters.commit + '"'
        if (headers.get('If-None-Match') === etag) return new Response(null, {status: 304})
        return Response.json([{sha: hash(counters.commit), commit: {tree: {sha: hash(2)}}}], {headers: {etag}})
      }
      const file = (path: string, n: number) => ({type: 'blob', mode: '100644', path, sha: hash(n)})
      if (path.endsWith('/trees/' + hash(2))) return Response.json({tree: [
        ...counters.missing ? [] : [file('.rumsdlc-project.json', 3)],
        file('state.json', counters.state), file('project-config.json', 5),
        {type: 'tree', path: 'documents', sha: hash(6)},
      ]})
      if (path.endsWith('/trees/' + hash(6) + '?recursive=1')) {
        return Response.json({tree: [file(doc.slice(10), 7)]})
      }
      assert.equal(headers.get('Accept'), 'application/vnd.github.raw+json')
      if (path.endsWith('/blobs/' + hash(3))) return Response.json(counters.invalid ? {} : bundle.manifest)
      if (path.endsWith('/blobs/' + hash(counters.state))) return new Response(state)
      if (path.endsWith('/blobs/' + hash(5))) return Response.json(bundle.config)
      if (path.endsWith('/blobs/' + hash(7))) return new Response('# 标题')
      throw new Error('Unexpected request ' + path)
    } finally {
      counters.active--
    }
  }
  const provider = new GitHubProvider({
    cache, getAccessToken: () => 'demo', fetch: request, timeoutMs: 150, onRevoked: repo => revoked.push(repo),
  })
  return { request, cache, provider, paths, counters, revoked, client: new RumClient([provider]) }
}
