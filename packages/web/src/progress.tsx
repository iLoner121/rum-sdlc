import type { IterationProgress, ProjectView, Topic } from '@rumsdlc/sdk'
import { projectURL } from './router.js'
import { Icon, label, Status } from './ui.js'

type PlanData = { members: Topic[] } | { round: IterationProgress }

// Use the entire membership, independent of preview limits or list filters.
function memberCounts(members: Topic[]) {
  const counts: Record<string, number> = {}
  for (const {status} of members) counts[status] = (counts[status] ?? 0) + 1
  return counts
}

const order = ['closed', 'ready', 'review', 'active', 'blocked', 'paused', 'planned',
  'completed', 'carry-forward', 'backlog', 'cancelled', 'superseded']

export function Distribution(data: PlanData) {
  const round = 'round' in data ? data.round : undefined
  if (round?.basis === 'draft-proposal') return <small>草案提议 · {round.total} 项</small>
  const counts = 'round' in data ? data.round.counts : memberCounts(data.members)
  const total = 'round' in data ? data.round.total : data.members.length
  if (!total) return <div class="distribution"><small>暂无关联需求</small></div>
  const frozen = round?.basis === 'historical-results'
  const ended = round ? round.closed_in_round_count : counts.closed ?? 0
  const states = order.filter(state => counts[state])
  let offset = 0
  return <div class="distribution">
    <div class="spread">
      <small>{frozen ? '本轮冻结结果 · ' + total + ' 项' : round
        ? '本轮已结束 ' + ended + ' / ' + total : '需求已关闭 ' + ended + ' / ' + total}</small>
      {round && !frozen && <small>当前排队 {round.current_queue_count} 项</small>}
    </div>
    <svg aria-hidden="true" viewBox={'0 0 ' + total + ' 1'} preserveAspectRatio="none">
      {states.map(state => {
        const start = offset
        offset += counts[state]
        return <rect key={state} data-state={state} x={start} width={counts[state]} height="1"/>
      })}
    </svg>
    <div class="legend">
      {states.map(state => <span data-state={state} key={state}>{label(state)} {counts[state]}</span>)}
    </div>
  </div>
}

// Compute each active scope once. The overview reuses it for the preview.
export function activePlans(project: ProjectView) {
  return [
    ...project.milestones.filter(m => m.status === 'active')
      .map(plan => ({plan, members: project.members(plan.id)})),
    ...project.iterations.filter(i => i.status === 'active')
      .map(plan => ({plan, round: project.iteration(plan.id)})),
  ]
}

export function CurrentPlans({project, plans, compact = false}: {
  project: ProjectView
  plans: ReturnType<typeof activePlans>
  compact?: boolean
}) {
  if (!plans.length) return compact ? <small>暂无进行中的计划</small> : null
  return <div class="current-plans" aria-label="当前计划">
    {plans.map(entry => {
      const {plan} = entry
      const round = 'round' in entry ? entry.round : undefined
      const page = round ? 'iterations' : 'milestones'
      return <a class="plan-link" key={plan.id} href={projectURL(project, page, {selected: plan.id})}>
        <span class="spread">
          <span class="plan-label">
            <Icon name={round ? 'cycle' : 'flag'}/>
            {round ? '当前迭代' : '当前里程碑'} · {plan.id}
          </span>
          <Status value={plan.status}/>
        </span>
        <strong>{plan.name}</strong>
        {compact ? round && <span class="round">
          <progress aria-label="本轮已结束" value={round.closed_in_round_count} max={round.total || 1}/>
          已结束 {round.closed_in_round_count} / {round.total}
        </span> : <Distribution {...entry}/>}
      </a>
    })}
  </div>
}
