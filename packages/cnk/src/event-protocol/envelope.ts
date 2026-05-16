import { ulid } from 'ulid'
import type { AgentEvent } from '../adapter.js'
import type { ModelEffort } from '../adapters/catalog.js'
import { buildBurnSummary, type BurnRouteType } from '../harness/burn.js'
import type { CEEnvelope } from './types.js'
import type { SkillManifestEntry } from '../harness/skills.js'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreate5m: number
  cacheCreate1h: number
}

export interface ParentContext {
  harness?: string
  sessionId?: string
  threadId?: string
  callId?: string
  [k: string]: unknown
}

export interface BuildTerminalArgs {
  subagentId: string
  agent: string
  model: string
  effort?: ModelEffort
  routeType?: BurnRouteType
  terminalEvent: Extract<AgentEvent, { type: 'done' | 'error' | 'agent_init_failed' }>
  tokenUsage: TokenUsage
  wallMs: number
  parentContext: ParentContext
  skillManifest?: SkillManifestEntry[]
  sequence: number
  resultRef?: string
}

export function buildTerminalEnvelope(a: BuildTerminalArgs): CEEnvelope {
  let terminal: 'done' | 'error' | 'cancelled' | 'timeout'
  let summary = ''
  let errorMessage: string | undefined
  if (a.terminalEvent.type === 'done') {
    terminal = 'done'
    summary = a.terminalEvent.summary.slice(0, 2048)
  } else if (a.terminalEvent.type === 'error') {
    terminal = 'error'
    errorMessage = a.terminalEvent.message
    summary = a.terminalEvent.message.slice(0, 2048)
  } else {
    terminal = 'error'
    errorMessage = a.terminalEvent.reason
    summary = a.terminalEvent.reason.slice(0, 2048)
  }

  const data: Record<string, unknown> = {
    terminal,
    summary,
    tokenUsage: a.tokenUsage,
    burn: buildBurnSummary({
      adapter: a.agent,
      model: a.model,
      effort: a.effort ?? null,
      routeType: a.routeType ?? 'relay',
      terminalKind: terminal,
      wallMs: a.wallMs,
      tokenUsage: a.tokenUsage,
    }),
    wallMs: a.wallMs,
  }
  if (errorMessage !== undefined) data['errorMessage'] = errorMessage
  if (a.resultRef !== undefined) data['resultRef'] = a.resultRef
  if (Object.keys(a.parentContext).length > 0) data['parentContext'] = a.parentContext
  if (a.skillManifest !== undefined && a.skillManifest.length > 0) data['skillManifest'] = a.skillManifest

  return {
    specversion: '1.0',
    id: ulid(),
    source: `cnk://localhost/runtime/cnk/subagent/${a.subagentId}`,
    type: 'dev.cnk.subagent.terminal.v1',
    subject: a.subagentId,
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    dataschema: 'https://schemas.cnk.dev/subagent.terminal.v1.json',
    protocolversion: '1',
    runtime: 'cnk',
    agent: a.agent,
    sequence: String(a.sequence),
    data,
  }
}
