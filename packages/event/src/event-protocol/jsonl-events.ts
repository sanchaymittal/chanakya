import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { eventsDir } from '@sanchaymittal/cnk-runtime'
import type { CEEnvelope } from './types.js'

const SUBAGENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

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
