import { ulid } from 'ulid'
import type { AgentEvent, BurnRouteType, ModelEffort, ParentContext, SkillManifestEntry } from '@sanchaymittal/cnk-adapters'
import { buildBurnSummary, type BurnCostEstimate } from './burn.js'
import type { CEEnvelope } from './types.js'

export type { ParentContext } from '@sanchaymittal/cnk-adapters'

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreate5m: number
  cacheCreate1h: number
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
  /** Real spend reported by the adapter's usage event, when available. See buildBurnSummary. */
  costActual?: BurnCostEstimate
  /** The adapter's tier is genuinely free (e.g. gemini free-oauth) — costActual of 0 is not an estimate. */
  costActualIsFree?: boolean
}

const SUMMARY_LIMIT_CHARS = 2048

function boundedSummary(raw: string): { summary: string; truncated: boolean; chars: number } {
  const truncated = raw.length > SUMMARY_LIMIT_CHARS
  return {
    summary: truncated ? raw.slice(0, SUMMARY_LIMIT_CHARS) : raw,
    truncated,
    chars: raw.length,
  }
}

export function buildTerminalEnvelope(a: BuildTerminalArgs): CEEnvelope {
  let terminal: 'done' | 'error' | 'cancelled' | 'timeout'
  let rawSummary = ''
  let errorMessage: string | undefined
  if (a.terminalEvent.type === 'done') {
    terminal = 'done'
    rawSummary = a.terminalEvent.summary
  } else if (a.terminalEvent.type === 'error') {
    terminal = 'error'
    errorMessage = a.terminalEvent.message
    rawSummary = a.terminalEvent.message
  } else {
    terminal = 'error'
    errorMessage = a.terminalEvent.reason
    rawSummary = a.terminalEvent.reason
  }
  const summary = boundedSummary(rawSummary)

  const data: Record<string, unknown> = {
    terminal,
    summary: summary.summary,
    tokenUsage: a.tokenUsage,
    burn: buildBurnSummary({
      adapter: a.agent,
      model: a.model,
      effort: a.effort ?? null,
      routeType: a.routeType ?? 'relay',
      terminalKind: terminal,
      wallMs: a.wallMs,
      tokenUsage: a.tokenUsage,
      costActual: a.costActual,
      costActualIsFree: a.costActualIsFree,
    }),
    wallMs: a.wallMs,
  }
  if (summary.truncated) {
    data['summaryTruncated'] = true
    data['summaryChars'] = summary.chars
    data['summaryLimitChars'] = SUMMARY_LIMIT_CHARS
    data['resultRef'] = a.resultRef ?? `cnk://localhost/runtime/daemon/subagent/${a.subagentId}/transcript`
  }
  if (errorMessage !== undefined) data['errorMessage'] = errorMessage
  if (a.resultRef !== undefined) data['resultRef'] = a.resultRef
  if (Object.keys(a.parentContext).length > 0) data['parentContext'] = a.parentContext
  if (a.skillManifest !== undefined && a.skillManifest.length > 0) data['skillManifest'] = a.skillManifest

  return {
    specversion: '1.0',
    id: ulid(),
    source: `cnk://localhost/runtime/daemon/subagent/${a.subagentId}`,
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
