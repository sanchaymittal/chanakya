import React from 'react'
import type { AgentEvent } from '../render/types.js'
import { parseMarkdown, type MdNode } from '../render/markdown.js'
import { theme } from './theme.js'
import { ToolCallGroup } from './ToolCallGroup.js'

export const MAX_TAIL_ROWS = 10

export interface LiveTailProps {
  events: AgentEvent[]
  subagentId: string | null
}

/**
 * Render a single MdNode as an inline JSX element.
 *
 * For inline nodes (text/bold/italic/code) we return a <span>/<b>/<i>
 * element that can be nested inside a parent <text> to stay on the same
 * terminal row.
 *
 * For block nodes (codeblock, bullet) we return a <box> / <text> that
 * the caller wraps in its own <box flexDirection="column">.
 */
function renderMdNode(node: MdNode, key: number): React.ReactNode {
  switch (node.type) {
    case 'text':
      return <span key={key} fg={theme.fg}>{node.content}</span>
    case 'bold':
      return <b key={key} fg={theme.fg}>{node.content}</b>
    case 'italic':
      return <i key={key} fg={theme.dim}>{node.content}</i>
    case 'code':
      return <span key={key} fg={theme.info} bg={theme.muted}>{node.content}</span>
    case 'codeblock':
      return (
        <box key={key} border={true} borderStyle="single" backgroundColor={theme.muted} padding={1}>
          <text fg={theme.info} wrap={true}>{node.content}</text>
        </box>
      )
    case 'bullet':
      return <text key={key} fg={theme.fg} wrap={true}>{`  • ${node.content}`}</text>
    case 'header':
      return <text key={key} fg={theme.accent} wrap={true}><b>{node.content}</b></text>
    case 'numbered':
      return <text key={key} fg={theme.fg} wrap={true}>{`  ${node.number}. ${node.content}`}</text>
    default:
      return null
  }
}

/**
 * Render an assistant message with markdown.
 *
 * Inline nodes (text/bold/italic/code) are grouped into <text> rows
 * so they appear on the same terminal line. Block nodes (codeblock, bullet)
 * get their own row inside a <box flexDirection="column">.
 */
function renderMessage(text: string, key: number): React.ReactNode {
  const nodes = parseMarkdown(text ?? '')

  // Group consecutive inline nodes together onto one <text> row.
  // Block nodes (codeblock, bullet) break the inline run.
  const rows: React.ReactNode[] = []
  let inlineRun: React.ReactNode[] = []
  let inlineKey = 0

  function flushInline(): void {
    if (inlineRun.length > 0) {
      rows.push(<text key={`inline-${inlineKey++}`} wrap={true}>{inlineRun}</text>)
      inlineRun = []
    }
  }

  for (let j = 0; j < nodes.length; j++) {
    const node = nodes[j]
    if (node.type === 'codeblock' || node.type === 'bullet' || node.type === 'header' || node.type === 'numbered') {
      flushInline()
      rows.push(renderMdNode(node, j))
    } else {
      // Inline: text, bold, italic, code
      inlineRun.push(renderMdNode(node, j))
    }
  }
  flushInline()

  return (
    <box key={key} flexDirection="column">
      {rows}
    </box>
  )
}

/**
 * Map an AgentEvent to a themed JSX node.
 */
function renderEvent(e: AgentEvent, i: number): React.ReactNode {
  switch (e.type) {
    case 'user_prompt':
      return (
        <box key={i} backgroundColor={theme.muted} padding={1}>
          <text fg={theme.fg} wrap={true}>{`> ${e.text}`}</text>
        </box>
      )

    case 'message':
      return renderMessage(e.text ?? '', i)

    case 'thought':
      return (
        <text key={i} fg={theme.dim} wrap={true}>
          {`thought: ${e.text ?? ''}`}
        </text>
      )

    case 'tool_call':
    case 'tool_result':
      return null

    case 'subagent_started':
      return (
        <text key={i} fg={theme.accent} wrap={true}>
          {`subagent_started agent=${e.agent} cwd=${e.cwd}`}
        </text>
      )

    case 'agent_init_started':
      return (
        <text key={i} fg={theme.dim} wrap={true}>
          agent_init_started
        </text>
      )

    case 'agent_init_ok':
      return (
        <text key={i} fg={theme.dim} wrap={true}>
          agent_init_ok
        </text>
      )

    case 'agent_init_failed':
      return (
        <text key={i} fg={theme.err} wrap={true}>
          {`agent_init_failed: ${e.reason ?? ''}`}
        </text>
      )

    case 'usage':
      return (
        <text key={i} fg={theme.dim} wrap={true}>
          usage
        </text>
      )

    case 'done':
      return (
        <text key={i} fg={theme.ok} wrap={true}>
          {`done: ${e.summary ?? ''}`}
        </text>
      )

    case 'error':
      return (
        <text key={i} fg={theme.err} wrap={true}>
          {`error: ${e.message ?? ''}`}
        </text>
      )

    default:
      return (
        <text key={i} wrap={true}>
          {JSON.stringify(e)}
        </text>
      )
  }
}

/**
 * Bounded inline live tail — last MAX_TAIL_ROWS events for the selected
 * subagent. No border, no flexGrow — fixed-row block above statusline.
 * Structurally cannot stretch into empty space (the bug class fixed).
 *
 * Events are rendered with themed colors per event type (§4 of spec) and
 * markdown styling for assistant messages (§5 of spec).
 */
export function LiveTail({ events, subagentId }: LiveTailProps): React.ReactNode {
  if (subagentId === null) {
    return (
      <box flexDirection="column">
        <text>no subagents active — dispatch one to view its tail</text>
      </box>
    )
  }
  const tail = events.slice(-MAX_TAIL_ROWS)
  return (
    <box flexDirection="column">
      <ToolCallGroup events={tail} />
      {tail.map((e, i) => renderEvent(e, i))}
    </box>
  )
}
