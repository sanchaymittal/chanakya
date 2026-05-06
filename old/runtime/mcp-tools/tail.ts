import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const TERMINAL_EVENT_TYPES = new Set([
  'task_complete',
  'task_failed',
  'task_failed_max_turns',
  'task_cancelled',
])

const def: ToolDefinition = {
  name: 'tail',
  description: 'Stream events for a run, cursor-based. Returns events strictly after `since` (event id) up to `limit` (default 100, max 1000). terminalReached=true if any task_complete/task_failed/task_failed_max_turns/task_cancelled event has been emitted.',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      since: { type: 'number', description: 'Last seen event id. Default: 0 (return all).' },
      limit: { type: 'number', description: 'Max events to return. Default: 100. Max: 1000.' },
    },
    required: ['runId'],
  },
}

function makeHandler(_server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const runId = String(input.runId ?? '')
    const since = Number(input.since ?? 0)
    const limit = Math.min(Number(input.limit ?? 100), 1000)
    if (!runId) {
      return JSON.stringify({ status: 'failure', error: 'runId is required', events: [], nextCursor: 0, terminalReached: false })
    }
    const home = process.env.CHANAKYA_HOME ?? join(process.env.HOME ?? '', '.chanakya')
    const filePath = join(home, 'events', `${runId}.jsonl`)
    if (!existsSync(filePath)) {
      return JSON.stringify({ events: [], nextCursor: 0, terminalReached: false })
    }
    const raw = readFileSync(filePath, 'utf8')
    const all: Array<{ id: number; ts: number; type: string; payload?: unknown }> = []
    let lineNum = 0
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      lineNum += 1
      try {
        const evt = JSON.parse(trimmed) as { id?: number; ts?: number; type: string; payload?: unknown }
        all.push({ id: evt.id ?? lineNum, ts: evt.ts ?? 0, type: evt.type, payload: evt.payload })
      } catch { /* skip malformed line */ }
    }
    const filtered = all.filter((e) => e.id > since)
    const limited = filtered.slice(0, limit)
    const nextCursor = limited.length > 0 ? limited[limited.length - 1].id : (all.length > 0 ? all[all.length - 1].id : since)
    const terminalReached = all.some((e) => TERMINAL_EVENT_TYPES.has(e.type))
    return JSON.stringify({ events: limited, nextCursor, terminalReached })
  }
}

export const tailTool = { def, makeHandler }
