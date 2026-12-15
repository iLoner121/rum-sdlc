import { useState } from 'preact/hooks'
import { type PagesSession, type SessionState, choices, projectRef } from './session.js'
import { projectURL } from './router.js'
import { Icon, Notice, Status } from './ui.js'

export function Connect({onConnect, canRemember = true}: {
  onConnect: (token: string, remember: boolean) => void
  canRemember?: boolean
}) {
  return <section class="card stack connect">
    <div>
      <small class="eyebrow">RumSDLC · 只读看板</small>
      <h2>连接 GitHub</h2>
    </div>
    <p>使用细粒度令牌。资源所有者应为管理仓库的所有者，仓库范围需包含
      <strong>RumSDLC_</strong> 管理仓库，Contents 设为 Read-only。</p>
    <form class="stack" onSubmit={event => {
      event.preventDefault()
      const input = event.currentTarget.querySelector<HTMLInputElement>('input[type=password]')!
      const token = input.value.trim()
      input.value = ''
      if (token) onConnect(token, !!event.currentTarget.querySelector('input[name=remember]:checked'))
    }}>
      <label class="stack">GitHub Token
        <input type="password" autoComplete="off" autoCapitalize="none" spellcheck={false}
          placeholder="粘贴只读令牌" required/>
      </label>
      {canRemember ? <div>
        <label class="check-option">
          <input type="checkbox" name="remember" aria-describedby="remember-hint"/>
          记住此设备
        </label>
        <small class="muted" id="remember-hint">令牌会加密保存在此浏览器，下次自动登录。仅在个人可信设备上勾选。</small>
      </div> : <small class="muted">此浏览器暂时无法记住登录，关闭页面后需重新连接。</small>}
      <div class="row">
        <button class="primary">连接 GitHub</button>
        <a target="_blank" rel="noreferrer" href="https://github.com/settings/personal-access-tokens/new?name=RumSDLC&contents=read">创建只读令牌 ↗</a>
      </div>
    </form>
    <small class="muted">令牌仅发送给 GitHub。退出会忘记登录，并清除本账号的关注列表、项目快照和已读文档。</small>
  </section>
}

export function Repositories({session, state}: {session: PagesSession; state: SessionState}) {
  const [filter, setFilter] = useState('')
  const candidates = choices(state)
  const rows = candidates.filter(row =>
    [row.locator, row.project?.name].some(value => value?.toLowerCase().includes(filter.trim().toLowerCase())))
  const [input, setInput] = useState('')
  const busy = state.loading
  const { counts } = state
  const empty = !candidates.length && !busy
  return <section class="card stack">
    <div class="spread">
      <div>
        <small class="eyebrow">GITHUB · {state.account?.login}</small>
        <h2>项目目录</h2>
      </div>
      <button disabled={busy} onClick={() => session.discover()}>发现可见项目</button>
    </div>
    {counts && !busy && <small class="muted">当前令牌可见 {counts.total} 个仓库，其中 {counts.private} 个私有仓库。</small>}
    {empty && counts && !state.error && <Notice>
      {counts.private ? '未找到以 RumSDLC_ 开头的管理仓库。' : '当前令牌未列出任何私有仓库。'}
      请在 <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noreferrer">GitHub 令牌设置</a>
      中核对资源所有者和仓库范围。All repositories 仅包含所选所有者的仓库。保存后重新发现。
    </Notice>}
    <details class="manual" open={empty || !!input}>
      <summary>手动添加仓库</summary>
      <form class="toolbar" onSubmit={async e => {
        e.preventDefault()
        if (await session.add(input.trim())) {
          setInput('')
          setFilter('')
        }
      }}>
        <input type="text" aria-label="仓库全名" placeholder="owner/RumSDLC_项目名" value={input} disabled={busy}
          autoCapitalize="none" spellcheck={false} onInput={e => setInput(e.currentTarget.value)}/>
        <button disabled={busy || !input.trim()}>验证并关注</button>
      </form>
    </details>
    {!!candidates.length && <>
      <p class="muted">点击项目名查看概览，勾选后加入看板。</p>
      <input type="search" aria-label="筛选项目" placeholder="搜索项目或仓库名" value={filter}
        onInput={e => setFilter(e.currentTarget.value)}/>
      {!rows.length && !busy && <Notice>暂无匹配项目</Notice>}
    </>}
    <div class="repository-list">
      {rows.map(row => {
        const match = state.watched.find(item => item.locator.toLowerCase() === row.locator.toLowerCase())
        const project = row.project
        const target = project && match?.projectId === project.projectId ? match : project
        return <div key={row.locator} class="row repository">
          <span class="repository-name">
            {target ? <a href={projectURL({source: projectRef(target)})}>
              {target.name || row.locator}<Icon name="next"/>
            </a> : <strong>{row.locator}</strong>}
            {target && target.name !== row.locator && <small>{row.locator}</small>}
            {row.error && <small>{row.error}</small>}
          </span>
          {!target && <Status value={row.status}/>}
          {(project || match) && <label class="check-option">
            <input type="checkbox" checked={!!match} disabled={busy} aria-label={'在看板关注 ' + row.locator}
              onChange={() => session.watch(match ? state.watched.filter(item => item !== match) : [...state.watched, project!])}/>
            {match ? '已关注' : '关注'}
          </label>}
        </div>
      })}
    </div>
    {!!state.watched.length && <a class="button primary" href="#/board">查看看板 · {state.watched.length} 个项目</a>}
  </section>
}
