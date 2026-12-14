import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { renderToString } from 'preact-render-to-string'
import { MemoryProvider, RumClient, type ProjectView, type SnapshotBundle } from '@rumsdlc/sdk'
import { App, type AppProps } from '../src/app.js'
import { Markdown } from '../src/document.js'
import { locate, parseRoute, projectURL, returnURL, withQuery } from '../src/router.js'
import { CollapsibleContent, isOverflowing, states, Status } from '../src/ui.js'

const {bundle, draft}: {bundle: SnapshotBundle; draft: SnapshotBundle} =
  JSON.parse(execFileSync('go', ['run', './golden'], {cwd: new URL('../../sdk/', import.meta.url), encoding: 'utf8'}))
const client = new RumClient([new MemoryProvider({
  'org/one': {...bundle, commitSha: 'abcdef12'.repeat(5)},
  'org/two': {...draft, status: 'stale-cache', error: 'timeout'},
})])
const result = await client.load(['org/one', 'org/two', 'org/missing'].map(locator => ({origin: 'memory', locator})))
const [one, two] = result.data

function html(hash: string, extra: Partial<AppProps> = {}) {
  return renderToString(<App mode="pages" initialHash={hash} result={result} client={client}
    onRefresh={() => {}} {...extra}/>)
}
function hrefs(page: string) {
  return Array.from(page.matchAll(/href="(#\/[^"]+)"/g), m => m[1].replaceAll('&amp;', '&'))
}
function topicLinks(page: string) {
  return hrefs(page).map(parseRoute).filter(r => r.page === 'detail')
}
function ids(page: string) {
  return topicLinks(page).map(r => r.topicId)
}
function assertDocumentFirst(page: string) {
  const document = page.indexOf('class="document"')
  assert.ok(document >= 0, 'missing description')
  assert.ok(page.indexOf('class="topic-list"') > document, 'the first topic preview must follow the description')
}

test('lifecycle badges pair each Chinese label with a distinct decorative icon', () => {
  const icons = new Set<string>()
  for (const [value, title] of Object.entries({...states, draft: '草案'})) {
    const badge = renderToString(<Status value={value}/>)
    assert.ok(badge.startsWith(`<span class="status" data-state="${value}">`) && badge.endsWith('</span>'), value)
    assert.match(title, /\p{Script=Han}/u)
    assert.equal(badge.replace(/<[^>]+>/g, '').trim(), title)
    const icon = badge.match(/<svg\b[^>]* aria-hidden="true"[^>]*>(.*?)<\/svg>/s)?.[1]
    assert.ok(icon, `missing decorative icon for ${value}`)
    assert.ok(!icons.has(icon), `duplicate icon for ${value}`)
    icons.add(icon)
  }
})

test('the board and overview mark both active plans independently of topic statuses', async () => {
  const board = html('#/board', {result: await client.load([one.source])})
  const overview = html(projectURL(one))
  const timeline = board.match(/<aside\b.*?<\/aside>/s)?.[0]
  const plans = overview.match(/aria-label="当前计划".*?(?=class="topic-list")/s)?.[0]
  for (const section of [timeline, plans]) {
    assert.ok(section)
    assert.ok((section.match(/class="status" data-state="active"/g)?.length ?? 0) >= 2)
  }
})

test('partial board identifies stale and missing sources without inventing zeroes', () => {
  const board = html('#/board')
  assert.match(board, /已同步 1 \/ 3/)
  assert.match(board, /org\/two · 缓存快照 · 读取超时/)
  assert.match(board, /org\/missing · 读取失败/)
  assert.match(board, /abcdef12abcdef12abcdef12abcdef12abcdef12/)
  assert.match(board, /当前里程碑/)
  assert.match(board, /当前迭代/)
  const id = one.topic('T1')!.id
  const rows = topicLinks(html('#/board?status=all')).filter(r => r.topicId === id)
  assert.deepEqual(new Set(rows.map(r => locate(result.data, r))), new Set([one, two]))
  assert.equal(locate([two], rows[0]), undefined)
  assert.match(html('#/board', {result: undefined, sources: '输入凭据'}), /输入凭据/)
  assert.doesNotMatch(html('#/board', {result: undefined}), /进行中|跨项目需求/)
  assert.match(html('#/cloud', {sources: '仓库发现'}), /仓库发现/)
})

test('one board queue includes each topic once per source, even with identical project and topic IDs', async () => {
  for (const board of [await client.load([one.source]), result]) {
    const page = html('#/board?status=all', {result: board})
    assert.equal(page.match(/class="topic-list"/g)?.length, 1)
    const links = topicLinks(page)
    assert.equal(links.length, board.data.flatMap(project => project.topics).length)
    for (const project of board.data) {
      const linked = links.filter(route => locate(board.data, route) === project)
      assert.deepEqual(linked.map(route => route.topicId).sort(), project.topics.map(topic => topic.id).sort())
    }
  }
})

test('legacy local routes use Project ID, modern routes require a complete source identity', () => {
  const local: ProjectView = {...one, source: {...one.source, origin: 'local', locator: 'registered'}}
  const old = parseRoute('#/projects/P-golden/topics/T1?tab=tasks')
  assert.equal(locate([one, local], old), local)
  assert.equal(locate([one], old), undefined)
  const url = projectURL(two, 'topics', {priority: 'P0', q: 'build & 编号'})
  const next = parseRoute(withQuery(parseRoute(url), {priority: '', offset: 30}))
  assert.equal(next.query.get('q'), 'build & 编号')
  assert.equal(next.query.has('priority'), false)
  assert.equal(locate([one, two], next), two)
  assert.equal(locate([one, two], parseRoute(url.replace('P-golden', 'P-foreign'))), undefined)
  assert.equal(parseRoute('#/projects/%ZZ/topics').page, 'board')
  const localPage = html('#/local?q=node', {mode: 'local', result: {...result, data: [local]},
    localInfo: '离线读取', projectSearchText: () => '/projects/node'})
  assert.match(localPage, /离线读取/)
  assert.match(localPage, /registered/)
  assert.doesNotMatch(localPage, /class="distribution"/)
})

test('milestone and overview previews retain scope and direct detail links', () => {
  const overview = html(projectURL(one))
  assertDocumentFirst(overview)
  assert.match(overview, /当前迭代/)
  // T1 and T3 belong to both plans. T6 is only in the round and T7 only in the active milestone.
  assert.deepEqual(ids(overview).sort(), ['T1', 'T3', 'T6', 'T7'].map(id => one.topic(id)!.id).sort())
  for (const {id} of one.milestones) {
    const page = html(projectURL(one, 'milestones', {selected: id}))
    assertDocumentFirst(page)
    assert.match(page, /class="distribution"/)
    assert.deepEqual(ids(page), one.members(id).slice(0, 6).map(t => t.id))
    assert.ok(hrefs(page).includes(projectURL(one, 'topics', {scope: 'all', milestone_id: id})))
  }
})

test('draft, active and closed previews follow distinct Go projections', () => {
  const proposed = html(projectURL(two, 'iterations', {selected: 'ITER-002'}))
  assertDocumentFirst(proposed)
  assert.match(proposed, /草案提议/)
  assert.deepEqual(ids(proposed), two.iteration('ITER-002').rows.map(row => row.id))
  const active = html(projectURL(one, 'iterations', {selected: 'ITER-002'}))
  assertDocumentFirst(active)
  assert.match(active, /当前排队/)
  assert.match(active, /本轮已结束/)
  assert.match(active, /class="distribution"/)
  assert.match(active, /<progress/)
  assert.deepEqual(ids(active), one.iteration('ITER-002').rows.map(row => row.id))
  const closed = html(projectURL(one, 'iterations', {selected: 'ITER-001'}))
  assertDocumentFirst(closed)
  assert.match(closed, /本轮冻结结果/)
  assert.match(closed, /Backlog/)
  assert.match(closed, /退回需求池/)
  assert.doesNotMatch(closed, /data-priority="P0"/)
  // T1 is active today, but the closed round must show its backlog result.
  assert.match(closed, /data-state="backlog"/)
  assert.doesNotMatch(closed.slice(closed.indexOf('class="document"')), /data-state="active"/)
  assert.deepEqual(ids(closed), one.iteration('ITER-001').rows.map(row => row.id))
  const frozen = topicLinks(closed).find(route => route.topicId === one.topic('T1')!.id)!
  assert.equal(frozen.query.get('history_workset'), 'ITER-001')
  const detail = html(withQuery(frozen, {disposition: 'superseded'}))
  assert.match(detail, /ITER-001 结束时 · 退回需求池/)
  assert.match(detail, /当前需求信息与正文/)
  const showAll = hrefs(closed).find(url => url.includes('scope=iteration'))!
  const list = html(showAll)
  assert.match(list, /冻结结果/)
  assert.doesNotMatch(list, /全部优先级/)
  assert.deepEqual(ids(list), one.iteration('ITER-001').rows.map(row => row.id))
})

test('plan summaries count all members and preserve the outcome of a closed round', () => {
  const milestone = html(projectURL(one, 'milestones', {selected: 'M0'}))
  assert.match(milestone, /需求已关闭 1 \/ 4/)
  for (const state of ['待开始', '进行中', '待评审', '已关闭']) assert.ok(milestone.includes(state + ' 1'))
  const active = html(projectURL(one, 'iterations', {selected: 'ITER-002'}))
  assert.match(active, /当前排队 3 项/)
  assert.match(active, /本轮已结束 1 \/ 4/)
  const draft = html(projectURL(two, 'iterations', {selected: 'ITER-002'}))
  assert.match(draft, /草案提议 · 4 项/)
  assert.doesNotMatch(draft, /class="distribution"/)
  const frozen = html(projectURL(one, 'iterations', {selected: 'ITER-001'}))
  assert.match(frozen, /本轮冻结结果 · 2 项/)
  assert.ok(frozen.includes('已取消 1') && frozen.includes('退回需求池 1'))
})

test('queue order, priority filters, removed participation and invalid filter recovery', () => {
  assert.deepEqual(ids(html(projectURL(one, 'pool'))), one.poolTopics().map(t => t.id))
  const list = html(projectURL(one, 'topics', {scope: 'iteration', basis: 'history', workset_id: 'ITER-002'}))
  assert.match(list, /已移出/)
  const url = projectURL(one, 'topics', {priority: 'P0', q: 'querY'})
  const [topic] = topicLinks(html(url))
  assert.equal(topic.topicId, one.topic('T1')!.id)
  assert.equal(returnURL(topic, one), url)
  assert.equal(returnURL(topic, two), projectURL(two, 'topics'))
  assert.equal(returnURL(parseRoute(withQuery(topic, {from: 'javascript:evil()'})), one), projectURL(one, 'topics'))
  assert.match(html('#/board?priority=P4'), /重置筛选/)
})

test('activity, history and untrusted project names are rendered as text', () => {
  assert.match(html(projectURL(one, 'topics', {tab: 'tasks'}, 'T1')), /t001/)
  assert.match(html(projectURL(one, 'topics', {tab: 'history'}, 'T1')), /topic.create/)
  const unsafe = {...one, project: {...one.project, name: '<img src=x onerror=prompt(1)>'}}
  const page = html(projectURL(one), {result: {...result, data: [unsafe]}})
  // The masthead contains the trusted static logo. No project content may inject images.
  assert.equal(page.match(/<img\b/g)?.length, 1)
  assert.doesNotMatch(page.slice(page.indexOf('<main')), /<img/)
  assert.match(page, /&lt;img/)
})

test('Markdown nodes allow managed links, headings and isolated websites only', () => {
  const text = [
    '# 说明', '# 说明', '[上文](#说明) [相对](../other.md#说明) [越界](../../../private.md)',
    '[阅读](https://example.test) [拒绝](javascript:evil) [凭据](https://user:secret@example.test)',
    '![图](https://example.test/image.gif)', '<script>alert(1)</script>', '',
    '| 第一列 | 第二列 |', '| --- | --- |', '| **强调** | _内容_ |',
  ].join('\n')
  const markup = renderToString(<Markdown text={text} path="documents/project/demo/page.md" follow={() => {}}/>)
  assert.match(markup, /data-anchor="说明-1"/)
  assert.match(markup, /rel="noopener noreferrer"/)
  assert.match(markup, /&lt;script(?:>|&gt;)/)
  assert.match(markup, /<table>/)
  assert.equal(markup.match(/<button/g)?.length, 2)
  assert.doesNotMatch(markup, /javascript:|secret|private\.md|<img|<script/)
})

test('folding uses measured height and deep links open their container', () => {
  assert.equal(isOverflowing(269, 270), false)
  assert.equal(isOverflowing(270, 270), false)
  assert.equal(isOverflowing(600, 270), true)
  const short = renderToString(<CollapsibleContent compact>简短</CollapsibleContent>)
  assert.doesNotMatch(short, /展开全文|<button/)
  assert.match(short, /data-expanded="false"/)
  const open = renderToString(<CollapsibleContent anchor="目标">正文</CollapsibleContent>)
  assert.match(open, /data-expanded="true"/)
})
