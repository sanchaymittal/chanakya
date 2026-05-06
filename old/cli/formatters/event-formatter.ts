import chalk from 'chalk'
import type { MemEvent } from '../../memory/mempalace'

export interface FormatOptions {
  expand?: boolean | string[]
  json?: boolean
}

const MAX_LINE = 150

function truncate(s: string, max = MAX_LINE): string {
  if (s.length <= max) return s
  const remaining = s.length - max
  return s.slice(0, max) + chalk.dim(` […${remaining} more]`)
}

function preview(value: unknown, maxChars: number): string {
  if (value === undefined || value === null) return ''
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  return s.slice(0, maxChars)
}

function shouldExpand(tool: string, opts: FormatOptions | undefined): boolean {
  if (!opts?.expand) return false
  if (opts.expand === true) return true
  if (Array.isArray(opts.expand)) return opts.expand.includes(tool)
  return false
}

function formatToolCall(payload: Record<string, unknown>): string {
  const tool = String(payload.tool ?? '?')
  const input = payload.input
  let inputPreview = ''
  if (input && typeof input === 'object') {
    const inputObj = input as Record<string, unknown>
    // Pick the most meaningful args: path, cmd, or first 2-3 key=value pairs
    const interestingKeys = ['path', 'cmd', 'command', 'content', 'file', 'query', 'url']
    const parts: string[] = []
    for (const k of interestingKeys) {
      if (k in inputObj) {
        parts.push(preview(inputObj[k], 60))
        if (parts.length >= 2) break
      }
    }
    if (parts.length === 0) {
      const entries = Object.entries(inputObj).slice(0, 2)
      for (const [k, v] of entries) {
        parts.push(`${k}=${preview(v, 40)}`)
      }
    }
    inputPreview = parts.join('  ')
  } else if (input !== undefined) {
    inputPreview = preview(input, 80)
  }
  const line = `${chalk.blue('⚙ CALL ')} ${chalk.bold(tool)}  ${inputPreview}`
  return truncate(line)
}

function formatToolResult(payload: Record<string, unknown>, tool: string, opts: FormatOptions | undefined): string {
  if (payload.error !== undefined) {
    const msg = String(payload.error)
    const preview200 = msg.slice(0, 200)
    const line = `${chalk.red('✗ ERROR')}  ${chalk.dim(tool)}  ${preview200}`
    return truncate(line)
  }
  const output = payload.output
  const outputStr = typeof output === 'string' ? output : JSON.stringify(output)
  const bytes = outputStr.length

  if (shouldExpand(tool, opts)) {
    const line = `${chalk.green('✓ RESULT')} ${bytes} bytes  ${outputStr}`
    return truncate(line)
  }
  const shown = outputStr.slice(0, 100)
  const hint = bytes > 100 ? chalk.dim('  [expand]') : ''
  const line = `${chalk.green('✓ RESULT')} ${bytes} bytes  ${shown}${hint}`
  return truncate(line)
}

/**
 * Format a pair of consecutive tool_call + tool_result events as a grouped block.
 */
export function formatPair(callEvent: MemEvent, resultEvent: MemEvent, opts?: FormatOptions): string {
  const callPayload = (callEvent.payload ?? {}) as Record<string, unknown>
  const resultPayload = (resultEvent.payload ?? {}) as Record<string, unknown>
  const tool = String(callPayload.tool ?? resultPayload.tool ?? '?')

  const callLine = formatToolCall(callPayload)
  const resultLine = formatToolResult(resultPayload, tool, opts)

  return `├─ ${callLine}\n└─ ${resultLine}`
}

/**
 * Format a single MemEvent into a human-readable string.
 */
export function formatEvent(event: MemEvent, opts?: FormatOptions): string {
  if (opts?.json) {
    return JSON.stringify(event)
  }

  const p = (event.payload ?? {}) as Record<string, unknown>

  switch (event.type) {
    case 'tool_call': {
      return formatToolCall(p)
    }

    case 'tool_result': {
      const tool = String(p.tool ?? '?')
      return formatToolResult(p, tool, opts)
    }

    case 'agent_started': {
      const agent = String(p.agent ?? '?')
      const line = `${chalk.cyan('▶ START ')} ${chalk.bold(agent)}`
      return truncate(line)
    }

    case 'run_complete': {
      const status = String(p.status ?? '?')
      const exitCode = p.exit_code !== undefined && p.exit_code !== null ? Number(p.exit_code) : null
      const signal = p.signal !== undefined && p.signal !== null ? String(p.signal) : null
      let suffix = ''
      if (exitCode !== null && exitCode !== 0) suffix += ` (exit=${exitCode}`
      else if (exitCode !== null) suffix += ` (exit=${exitCode}`
      if (signal !== null) suffix += suffix ? ` ${signal})` : ` (${signal})`
      else if (suffix) suffix += ')'
      const color = status === 'success' ? chalk.green : chalk.red
      const icon = status === 'success' ? '✓ DONE  ' : '✗ FAIL  '
      const line = `${color(icon)} run_complete${suffix}`
      return truncate(line)
    }

    case 'task_complete': {
      const taskId = String(p.taskId ?? p.summary ?? '?')
      const line = `${chalk.green('✓ DONE  ')} ${taskId}`
      return truncate(line)
    }

    case 'task_failed': {
      const reason = String(p.reason ?? '?')
      const line = `${chalk.red('✗ FAIL  ')} ${reason}`
      return truncate(line)
    }

    case 'subtask_complete': {
      const taskId = String(p.taskId ?? p.name ?? '?')
      const line = `${chalk.green('✓ DONE  ')} ${chalk.dim('subtask')} ${taskId}`
      return truncate(line)
    }

    case 'subtask_failed': {
      const taskId = String(p.taskId ?? p.name ?? '?')
      const reason = String(p.reason ?? '?')
      const line = `${chalk.red('✗ FAIL  ')} ${chalk.dim('subtask')} ${taskId}  ${reason}`
      return truncate(line)
    }

    case 'task:decision': {
      const attempt = String(p.attempt ?? '?')
      const agent = String(p.agent ?? '?')
      const model = String(p.model ?? '?')
      const effort = String(p.effort ?? 'medium')
      const root = String(p.worktree_root ?? '')
      const branch = String(p.worktree_branch ?? '')
      const head = `${chalk.magenta('▶ DECIDE')} attempt#${attempt}  agent=${chalk.bold(agent)}  model=${model}  effort=${effort}`
      if (!root && !branch) return truncate(head)
      const cont = `         worktree=${chalk.dim(root)}  branch=${chalk.dim(branch)}`
      return `${truncate(head)}\n${truncate(cont)}`
    }

    default: {
      if (event.type.startsWith('state:')) {
        const value = String(p.state ?? event.type.replace('state:', ''))
        const line = `${chalk.gray('· state ')} ${value}`
        return truncate(line)
      }
      // Fallback for unknown event types
      const line = `${chalk.dim(event.type)}  ${JSON.stringify(event.payload)}`
      return truncate(line)
    }
  }
}

/**
 * Format a stream of events, automatically grouping tool_call + tool_result pairs by tool name.
 * Handles interleaved/parallel tool execution by matching on payload.tool instead of adjacency.
 * Uses a FIFO queue per tool name to handle multiple concurrent calls to the same tool.
 */
export function formatEventStream(events: MemEvent[], opts?: FormatOptions): string[] {
  const lines: string[] = []
  const pendingCalls = new Map<string, Array<{ event: MemEvent; lineIndex: number }>>() // Map<toolName, queue of pending calls>
  const processed = new Set<number>()

  for (let i = 0; i < events.length; i++) {
    if (processed.has(i)) continue

    const e = events[i]

    if (e.type === 'tool_call') {
      const toolName = String((e.payload as { tool?: string })?.tool ?? 'unknown')
      const lineIndex = lines.length
      lines.push(formatEvent(e, opts))
      if (!pendingCalls.has(toolName)) {
        pendingCalls.set(toolName, [])
      }
      pendingCalls.get(toolName)!.push({ event: e, lineIndex })
    } else if (e.type === 'tool_result') {
      const toolName = String((e.payload as { tool?: string })?.tool ?? 'unknown')
      const queue = pendingCalls.get(toolName)
      const pending = queue?.[0] // FIFO: take first pending call

      if (pending !== undefined) {
        // Found matching tool_call: combine into pair
        lines[pending.lineIndex] = formatPair(pending.event, e, opts)
        queue!.shift() // Remove from queue
        if (queue!.length === 0) {
          pendingCalls.delete(toolName)
        }
        processed.add(i)
      } else {
        // No matching call found: render as singleton
        lines.push(formatEvent(e, opts))
      }
    } else {
      lines.push(formatEvent(e, opts))
    }
  }

  return lines
}
