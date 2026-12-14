import type { ComponentChildren } from 'preact'
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { MultiSourceResult, ProjectView } from '@rumsdlc/sdk'

const paths = {
  board: 'M3 3h7v10H3zM14 3h7v6h-7zM3 17h7v4H3zM14 13h7v8h-7z',
  local: 'M3 4h18v13H3zM12 17v4m-5 0h10',
  cloud: 'M7 19a5 5 0 1 1 0-10 6 6 0 0 1 11.6 2A4 4 0 1 1 18 19Z',
  refresh: 'M20 5v5h-5M4 19v-5h5M20 10a8 8 0 0 0-15-2M4 14a8 8 0 0 0 15 2',
  folder: 'M2 7a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20',
  next: 'm9 6 6 6-6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  filters: 'M3 6h18M6 12h12M9 18h6',
  list: 'M9 6h12M9 12h12M9 18h12M3 5l1 1 2-2M3 11l1 1 2-2M3 17l1 1 2-2',
  chart: 'M4 20V10h3v10zM11 20V4h3v16zM18 20v-7h3v7z',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5Q17 3 12 6v14',
  flag: 'M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0',
  cycle: 'M21 12a9 9 0 1 1-9-9h4m-3-3 3 3-3 3M12 8v5l3 2',
}
export function Icon({name}: {name: keyof typeof paths}) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round">
    <path d={paths[name]}/>
  </svg>
}

export const states = {
  planned: '待开始', active: '进行中', review: '待评审', ready: '待交付',
  paused: '已暂停', blocked: '受阻', closed: '已关闭',
}
const labels: Record<string, string> = {
  ...states,
  draft: '草案', done: '已完成', completed: '完成', 'carry-forward': '结转',
  backlog: '退回需求池', cancelled: '已取消', superseded: '被替代',
  delivered: '已交付', 'research-complete': '研究完成', replanned: '重新规划',
  deferred: '已转出', removed: '已移出', current: '当前排队', 'completed-in-round': '本轮已结束',
  fresh: '已同步', 'stale-cache': '缓存快照', failed: '读取失败', valid: '已验证',
  available: '可用', missing: '身份文件缺失', invalid: '身份无效', unavailable: '不可用',
  investigate: '调查', design: '设计', implement: '实现', verify: '验证', process: '流程处理',
  local: '本机', github: 'GitHub', memory: '模拟',
  authentication: '请核对账号', permission: '当前账号无权读取', network: '网络不可用',
  'path-unavailable': '工程位置不可用', 'identity-conflict': '身份冲突',
  'identity-invalid': '项目身份无效', 'rate-limited': '请求受限，请稍后刷新',
  timeout: '读取超时', 'too-large': '文档超出可预览大小', stale: '版本已变化，请刷新',
}
export function label(value: string) {
  return Object.hasOwn(labels, value) ? labels[value] : value
}

// Distinct silhouettes keep the workflow legible without relying on colour.
const circle = 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20Z'
const check = circle + 'M7.5 12l3 3 6-6'
const symbols = new Map([
  ['draft', 'M5 16 17 4l3 3L8 19l-5 2zM14 7l3 3'],
  ['planned', circle],
  ['active', circle + 'M12 6v6l4 2'],
  ['review', 'M2 12Q12-3 22 12 12 27 2 12ZM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'],
  ['ready', 'M3 12 21 4l-7 17-3-7zM11 14 21 4'],
  ['paused', circle + 'M9 8v8m6-8v8'],
  ['blocked', 'M8 2h8l6 6v8l-6 6H8l-6-6V8zM12 7v6m0 4v.1'],
  ['closed', check], ['done', check], ['completed', check], ['delivered', check],
  ['valid', check], ['available', check], ['fresh', check],
  ['cancelled', circle + 'M9 9l6 6m0-6-6 6'],
  ['carry-forward', 'M3 12h17m-7-7 7 7-7 7'],
  ['backlog', 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2'],
])

export function Status({value}: {value: string}) {
  return <span class="status" data-state={value}>
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={symbols.get(value) ?? circle + 'M12 11v5m0-9v.1'}/>
    </svg>
    {label(value)}
  </span>
}

export function Notice({children}: {children: ComponentChildren}) {
  return <div role="status" class="notice">{children}</div>
}

export function Copy({label, value}: {label: string; value: string}) {
  const [message, setMessage] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setMessage('已复制')
    } catch {
      setMessage('请手动复制 ' + value)
    }
  }
  return <div class="row">
    <button type="button" onClick={copy}>{label}</button>
    <small role="status">{message}</small>
  </div>
}

export function SourceSyncBanner({result}: {result: MultiSourceResult<ProjectView[]>}) {
  const {total, fresh, failed, stale} = result.coverage
  if (!total) return null
  const description = result.sources.some(s => s.source.origin === 'local') ? '已读取' : '已同步'
  if (fresh === total) return <span class="muted" role="status">{description} {fresh} / {total} 个项目</span>
  return <Notice>
    <strong>{description} {fresh} / {total} 个项目</strong>
    {stale > 0 && <span> · 含 {stale} 份缓存快照</span>}
    {failed > 0 && <span> · 汇总未计入 {failed} 个不可用项目</span>}
    {result.sources.filter(s => s.status !== 'fresh').map(s =>
      <div>{s.source.locator} · {label(s.status)}{s.error && ' · ' + label(s.error)}</div>
    )}
  </Notice>
}

export function SourceVersion({project}: {project: ProjectView}) {
  const {revision, status, syncedAt, commitSha, source} = project
  const time = new Date(syncedAt)
  return <div class="source-version muted row">
    <span>{label(source.origin)} · {source.locator}</span>
    {status !== 'fresh' && <Status value={status}/>}
    <span>revision {revision}</span>
    <time dateTime={syncedAt} title={syncedAt}>{Number.isFinite(+time) ? time.toLocaleString() : syncedAt}</time>
    {commitSha && <details><summary>SHA {commitSha.slice(0, 8)}</summary><code>{commitSha}</code></details>}
  </div>
}

export function Disclosure({summary, children}: {
  summary: ComponentChildren
  children: ComponentChildren
}) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>
    {open && children}
  </details>
}

export function isOverflowing(contentHeight: number, limit: number) {
  return contentHeight > limit
}

// ResizeObserver tracks line wrapping and font loading. No character-count guesses.
export function CollapsibleContent({children, compact = false, anchor = ''}: {
  children: ComponentChildren
  compact?: boolean
  anchor?: string
}) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(Boolean(anchor))
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    const viewport = box.current!
    const content = viewport.firstElementChild!
    const limit = viewport.nextElementSibling!
    function measure() {
      setOverflows(isOverflowing(content.clientHeight, limit.clientHeight))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    observer.observe(limit)
    measure()
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!anchor) return
    setExpanded(true)
    const frame = requestAnimationFrame(() => {
      const target = Array.from(box.current!.querySelectorAll<HTMLElement>('[data-anchor]'))
        .find(node => node.dataset.anchor === anchor.toLowerCase())
      target?.focus({preventScroll: true})
      target?.scrollIntoView({block: 'start'})
    })
    return () => cancelAnimationFrame(frame)
  }, [anchor])
  function toggle() {
    if (expanded && box.current!.getBoundingClientRect().top < 0) {
      box.current!.scrollIntoView({block: 'start'})
    }
    setExpanded(!expanded)
  }
  return <div class={compact ? 'fold compact' : 'fold'}>
    <div ref={box} id={id} class="fold-viewport" data-expanded={expanded}
      data-overflow={overflows} onFocusCapture={e => {
        if (e.target instanceof Element &&
            e.target.getBoundingClientRect().bottom > box.current!.getBoundingClientRect().bottom) {
          setExpanded(true)
        }
      }}>
      <div class="fold-body">{children}</div>
    </div>
    <div class="fold-limit" aria-hidden="true"/>
    {overflows && <button type="button" class="link fold-action" aria-expanded={expanded}
      aria-controls={id} onClick={toggle}>{expanded ? '收起' : '展开全文'}</button>}
  </div>
}

const fields: Record<string, string> = {
  closed_on: '结束日期', outcome: '结束结果', summary: '总结', result: '结果', changes: '变更',
  reason: '原因', evidence: '依据', decision: '决定', verification: '验证', delivery_record: '交付记录',
  acceptance: '验收', retention: '保留记录', successor: '后继', goal_acceptance: '目标接受依据',
  integration_target: '整合目标', delivery_scope: '交付范围', memberships: '关闭时归属',
}
export function Records({data}: {data: Record<string, unknown>}) {
  const entries = Object.entries(data).filter(([key, value]) =>
    value != null && key !== 'results' && key !== 'extensions')
  return <dl class="records">{entries.map(([key, value]) =>
    <div key={key}>
      <dt>{Object.hasOwn(fields, key) ? fields[key] : key}</dt>
      <dd>{key === 'outcome' ? <Status value={String(value)}/> :
        <CollapsibleContent compact>
          {typeof value === 'object' ? <pre>{JSON.stringify(value, null, 2)}</pre> : String(value)}
        </CollapsibleContent>}
      </dd>
    </div>
  )}</dl>
}
