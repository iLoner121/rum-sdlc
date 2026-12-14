import { useState } from 'preact/hooks'
import { type PagesSession, type SessionState, choices } from './session.js'
import { Notice, Status } from './ui.js'

export function Connect({onConnect, loading}: {onConnect: (token: string) => void; loading?: boolean}) {
  return <section class="card stack connect">
    <div>
      <small class="eyebrow">RumSDLC · 只读看板</small>
      <h2>连接 GitHub</h2>
    </div>
    <p>使用细粒度个人访问令牌，仅选择要查看的 RumSDLC_ 管理仓库。权限设置为 <strong>Contents · Read-only</strong>。</p>
    <form class="stack" onSubmit={event => {
      event.preventDefault()
      const input = event.currentTarget.querySelector('input')!
      const token = input.value.trim()
      input.value = ''
      if (token) onConnect(token)
    }}>
      <label class="stack">GitHub Token
        <input type="password" autoComplete="off" autoCapitalize="none" spellcheck={false}
          placeholder="粘贴只读令牌" required disabled={loading}/>
      </label>
      <div class="row">
        <button class="primary" disabled={loading}>连接 GitHub</button>
        <a target="_blank" rel="noreferrer" href="https://github.com/settings/personal-access-tokens/new">创建只读令牌 ↗</a>
      </div>
    </form>
    <small class="muted">令牌仅在本次会话中使用，直接发送给 GitHub。此浏览器会按账号保存关注列表、项目快照和已读文档。共享设备请在离开前退出并清除缓存。</small>
  </section>
}

export function Repositories({session, state}: {session: PagesSession; state: SessionState}) {
  const [filter, setFilter] = useState('')
  const rows = choices(state).filter(row =>
    [row.locator, row.project?.name].some(value => value?.toLowerCase().includes(filter.trim().toLowerCase())))
  const [input, setInput] = useState('')
  const busy = state.loading
  return <section class="card stack">
    <div class="spread">
      <div>
        <small class="eyebrow">GITHUB · {state.account?.login}</small>
        <h2>关注管理仓库</h2>
      </div>
      <button disabled={busy} onClick={() => session.discover()}>发现可见项目</button>
    </div>
    <p class="muted">勾选要显示在看板上的项目。</p>
    <details class="manual">
      <summary>手动添加仓库</summary>
      <form class="toolbar" onSubmit={async e => {
        e.preventDefault()
        await session.add(input.trim())
        setInput('')
      }}>
        <input type="text" aria-label="仓库全名" placeholder="owner/repo" value={input} disabled={busy}
          autoCapitalize="none" spellcheck={false} onInput={e => setInput(e.currentTarget.value)}/>
        <button disabled={busy || !input.trim()}>验证并关注</button>
      </form>
    </details>
    <input type="search" aria-label="筛选项目" placeholder="搜索项目或仓库名" value={filter}
      onInput={e => setFilter(e.currentTarget.value)}/>
    {!rows.length && !busy && <Notice>{filter ? '暂无匹配项目' : '当前没有可见项目。请检查仓库权限，或输入完整仓库名。'}</Notice>}
    <div class="repository-list">
      {rows.map(row => {
        const match = state.watched.find(item => item.locator.toLowerCase() === row.locator.toLowerCase())
        const project = row.project
        return <label key={row.locator} class="row repository">
          <input type="checkbox" checked={!!match} disabled={busy || (!project && !match)}
            onChange={() => session.watch(match ? state.watched.filter(item => item !== match) : [...state.watched, project!])}/>
          <span><strong>{project?.name || row.locator}</strong>
            {project && project.name !== row.locator && <small class="muted"> · {row.locator}</small>}
            {row.error && <small> · {row.error}</small>}
          </span>
          <Status value={row.status}/>
        </label>
      })}
    </div>
    {!!state.watched.length && <a class="button primary" href="#/board">查看看板 · {state.watched.length} 个项目</a>}
  </section>
}
