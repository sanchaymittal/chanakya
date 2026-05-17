import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CEEnvelope } from './types.js'

const SUBAGENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function home(): string {
  return process.env.CNK_HOME ?? join(homedir(), '.cnk')
}

/** Directory holding per-subagent event JSONL files (`~/.cnk/events/<uuid>.jsonl`). */
export function eventsDir(): string {
  return join(home(), 'events')
}

export function eventsPath(subagentId: string): string {
  if (!SUBAGENT_ID_RE.test(subagentId)) {
    throw new Error(`invalid subagentId: ${JSON.stringify(subagentId.slice(0, 64))}`)
  }
  return join(eventsDir(), `${subagentId}.jsonl`)
}

export function appendCEEvent(env: CEEnvelope): void {
  mkdirSync(eventsDir(), { recursive: true })
  const line = JSON.stringify(env) + '\n'
  appendFileSync(eventsPath(env.subject), line, 'utf8')
}
