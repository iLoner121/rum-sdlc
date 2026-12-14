import { createContext, h, type ComponentChildren } from 'preact'
import { useContext, useEffect, useState } from 'preact/hooks'
import { Lexer, type MarkedToken, type Token } from 'marked'
import { resolveDocumentLink, type ProjectView, type RumClient } from '@rumsdlc/sdk'
import { CollapsibleContent, Notice, label } from './ui.js'

type Target = {path: string; anchor: string}
interface MarkdownProps {
  text: string
  path: string
  follow: (target: Target) => void
}

function external(href: string) {
  if (!/^https?:\/\//i.test(href)) return false
  try {
    const url = new URL(href)
    return !url.username && !url.password
  } catch {
    return false
  }
}

// Use only the lexer. HTML, attributes and event handlers never come from a document.
export function Markdown({text, path, follow}: MarkdownProps) {
  const headings = new Map<string, number>()
  function nodes(tokens: Token[]): ComponentChildren {
    return tokens.map(token => {
      // No custom extensions are installed on this lexer.
      const item = token as MarkedToken
      switch (item.type) {
        case 'space': case 'def': return null
        case 'text': return item.tokens ? nodes(item.tokens) : item.text
        case 'html': case 'escape': return item.text
        case 'code': return <pre><code>{item.text}</code></pre>
        case 'codespan': return <code>{item.text}</code>
        case 'hr': return <hr/>
        case 'br': return <br/>
        case 'heading': {
          const slug = item.text.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s+/g, '-')
          const count = headings.get(slug) ?? 0
          headings.set(slug, count + 1)
          return h('h' + Math.min(6, item.depth + 1), {
            'data-anchor': count ? slug + '-' + count : slug, tabIndex: -1,
          }, nodes(item.tokens))
        }
        case 'paragraph': return <p>{nodes(item.tokens)}</p>
        case 'blockquote': return <blockquote>{nodes(item.tokens)}</blockquote>
        case 'em': return <em>{nodes(item.tokens)}</em>
        case 'strong': return <strong>{nodes(item.tokens)}</strong>
        case 'del': return <del>{nodes(item.tokens)}</del>
        case 'list': return item.ordered
          ? <ol start={item.start || 1}>{nodes(item.items)}</ol>
          : <ul>{nodes(item.items)}</ul>
        case 'list_item': return <li>
          {item.task && (item.checked ? '☑ ' : '☐ ')}{nodes(item.tokens)}
        </li>
        case 'table': return <div class="table-scroll">
          <table>
            <thead><tr>{item.header.map(cell => <th>{nodes(cell.tokens)}</th>)}</tr></thead>
            <tbody>{item.rows.map(row =>
              <tr>{row.map(cell => <td>{nodes(cell.tokens)}</td>)}</tr>)}</tbody>
          </table>
        </div>
        case 'image': return <span class="muted">[图片 · {item.text || '未加载'}]</span>
        case 'link': {
          const title = nodes(item.tokens)
          if (external(item.href)) {
            return <a href={item.href} rel="noopener noreferrer" target="_blank">{title}</a>
          }
          const target = resolveDocumentLink(path, item.href)
          return target
            ? <button class="link" type="button" onClick={() => follow(target)}>{title}</button>
            : <span title="仅支持受管文档与网页链接">{title}</span>
        }
      }
    })
  }
  try {
    return <article class="markdown">{nodes(Lexer.lex(text))}</article>
  } catch {
    return <pre>{text}</pre>
  }
}

export const Reader = createContext<RumClient | null>(null)

function DocumentBody({project, target, follow}: {
  project: ProjectView
  target: Target
  follow: MarkdownProps['follow']
}) {
  const client = useContext(Reader)!
  const [text, setText] = useState<string | null>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let live = true
    setText(undefined)
    setError('')
    client.document(project, target.path).then(
      value => { if (live) setText(value) },
      reason => { if (live) setError(label(reason?.code || reason?.message || '读取失败')) },
    )
    return () => { live = false }
  }, [client, project, target.path, attempt])
  if (error) return <Notice>文档读取失败 · {error} <button onClick={() => {
    setError('')
    retry(attempt + 1)
  }}>重试</button></Notice>
  if (text === undefined) return <p role="status" class="muted">正在读取文档…</p>
  if (text === null || !text.trim()) return <p class="muted">{text === null ? '尚未建立这份文档' : '正文为空'}</p>
  return <CollapsibleContent key={target.anchor} anchor={target.anchor}>
    <Markdown text={text} path={target.path} follow={follow}/>
  </CollapsibleContent>
}

export function Document({project, path}: {project: ProjectView; path: string}) {
  // Replacing the selected entity also replaces its private navigation stack.
  return <DocumentStack key={JSON.stringify([project.source, path, project.revision, project.commitSha])}
    project={project} path={path}/>
}

function DocumentStack({project, path}: {project: ProjectView; path: string}) {
  const [stack, setStack] = useState<Target[]>([{path, anchor: ''}])
  const target = stack.at(-1)!
  const follow = (next: Target) => setStack(prev => [...prev, next])
  return <div class="document">
    {stack.length > 1 && <div class="row">
      <button type="button" onClick={() => setStack(stack.slice(0, -1))}>← 返回上级正文</button>
      <small class="muted">{target.path}</small>
    </div>}
    <DocumentBody key={target.path} project={project} target={target} follow={follow}/>
  </div>
}
