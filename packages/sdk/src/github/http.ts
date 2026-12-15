export class GitHubError extends Error {
  constructor(readonly kind: 'auth' | 'denied' | 'missing' | 'rate' | 'network' | 'identity' | 'invalid', message: string) {
    super(message)
  }
}

export interface TransportOptions {
  getAccessToken: () => Promise<string> | string
  fetch?: typeof fetch
  concurrency?: number
  timeoutMs?: number
}

const MB = 1024 * 1024

// Report only the operation, never a URL, credential or repository response.
function accessError(path: string, status: 403 | 404) {
  const kind = status === 403 ? 'denied' : 'missing'
  const error = (detail: string) => new GitHubError(kind, `GitHub ${status} · ${detail}`)
  if (path === '/user') return error('无法验证登录账号，请检查 GitHub 令牌。')
  if (path.startsWith('/user/repos?')) return error('无法列出仓库，请检查令牌的仓库范围或手动添加。')
  if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) {
    return error('无法读取仓库信息。请核对仓库全名、登录账号和令牌的资源所有者（Resource owner）。')
  }
  if (path.includes('/commits?')) return error('无法读取默认分支的提交。请检查 Contents 只读权限和默认分支。')
  if (path.includes('/git/trees/')) return error('无法读取文件树，请检查 Contents 只读权限并刷新。')
  return error('无法读取文件内容，请检查 Contents 只读权限并刷新。')
}

async function read(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new GitHubError('invalid', 'GitHub 返回了空响应')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let result = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return result + decoder.decode()
      bytes += value.byteLength
      if (bytes > limit) throw new GitHubError('invalid', '文件超出读取上限')
      result += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

function rateLimit(headers: Headers) {
  const after = headers.get('Retry-After')
  const retry = after && /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after ?? '')
  const reset = Number(headers.get('X-RateLimit-Reset')) * 1000
  const until = retry || reset
  return until > Date.now() ? until : Date.now() + 60_000
}

/** One transport belongs to one authenticated session. Quota and slots apply across repositories. */
export class GitHubTransport {
  private readonly abort = new AbortController()
  private readonly queue: (() => void)[] = []
  private slots: number
  private resumeAt = 0

  constructor(private readonly options: TransportOptions) {
    this.slots = options.concurrency ?? 3
    if (!Number.isSafeInteger(this.slots) || this.slots < 1) throw new RangeError('Invalid concurrency')
  }

  close() { this.abort.abort() }

  async get(path: string, options: { etag?: string; raw?: boolean; limit?: number } = {}) {
    if (this.slots) this.slots--
    else await new Promise<void>(run => this.queue.push(run))
    const controller = new AbortController()
    const signal = controller.signal
    const abort = () => controller.abort()
    this.abort.signal.addEventListener('abort', abort, { once: true })
    const timeout = setTimeout(abort, this.options.timeoutMs ?? 20_000)
    try {
      if (this.abort.signal.aborted) throw new GitHubError('auth', '会话已结束')
      this.checkQuota()
      const token = (await this.options.getAccessToken()).trim()
      if (!token) throw new GitHubError('auth', '请提供只读 GitHub Token')
      const headers = new Headers({
        Accept: options.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
      })
      if (options.etag) headers.set('If-None-Match', options.etag)
      const request = this.options.fetch ?? globalThis.fetch
      const response = await request('https://api.github.com' + path, {
        headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      })
      const status = response.status
      if (status === 304 && options.etag) return { unchanged: true } as const
      if (status === 429 || (status === 403 && (response.headers.has('Retry-After') ||
          response.headers.get('X-RateLimit-Remaining') === '0'))) {
        this.resumeAt = Math.max(this.resumeAt, rateLimit(response.headers))
        this.checkQuota()
      }
      if (status === 401) throw new GitHubError('auth', 'GitHub 凭据已失效，请重新连接')
      if (status === 403 || status === 404) throw accessError(path, status)
      if (!response.ok) throw new GitHubError(status >= 500 ? 'network' : 'invalid', 'GitHub 请求失败 (' + status + ')')
      const text = await read(response, options.limit ?? 8 * MB)
      return { unchanged: false, text, etag: response.headers.get('ETag') ?? undefined } as const
    } catch (e) {
      if (e instanceof GitHubError) throw e
      if (e instanceof TypeError && !signal.aborted && e.message.includes('encoded data')) {
        throw new GitHubError('invalid', '文件编码无效')
      }
      throw new GitHubError('network', signal.aborted ? '读取超时或已取消' : 'GitHub 暂时无法连接')
    } finally {
      this.abort.signal.removeEventListener('abort', abort)
      clearTimeout(timeout)
      controller.abort()
      const next = this.queue.shift()
      if (next) next()
      else this.slots++
    }
  }

  private checkQuota() {
    if (Date.now() < this.resumeAt) {
      throw new GitHubError('rate', 'GitHub 请求受限，请在 ' + new Date(this.resumeAt).toLocaleTimeString() + ' 后刷新')
    }
  }

  async json(path: string) {
    const result = await this.get(path)
    return JSON.parse(result.text!)
  }

  async blob(path: string, limit = 100 * MB) {
    const result = await this.get(path, { raw: true, limit })
    return result.text!
  }
}
