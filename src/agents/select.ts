import { loadRegistry } from './registry'
import type { AgentConfig } from './registry'
import { SCORERS } from './scorers/registry'
import type { EnrichedModel, ParamScorer, PriorityRule, SelectionCtx } from './scorers/types'
import { HARD_FILTER_WEIGHT } from './scorers/types'
import { hashContext, putDecision, getFreshDecision, getStateVersion, CACHE_SCHEMA_VERSION, type Decision } from './decision-cache'
import { BlockerError } from './blockers'
import { getBenches } from '../bench'
import type { BenchProvider } from '../bench/types'
import { exec } from 'node:child_process'
import { loadQuotaCache, getCachedOrProbeQuota } from './quota'
import { appendEvent } from '../memory/sqlite'

export interface SelectOptions {
  agents?: AgentConfig[]
  benchProvider: BenchProvider
  config: any
  runId?: string
  taskId?: string
  threadId?: string
  isPinned?: boolean  // True when agent is pinned (skip cache)
}

function runCheck(cmd: string): Promise<boolean> {
  return new Promise(r => exec(cmd, err => r(!err)))
}

function scoreModelDetailed(
  m: EnrichedModel,
  ctx: SelectionCtx,
  weights: Record<string, number>,
): { total: number | null; perScorer: Record<string, number | null> } {
  let num = 0, den = 0, hardPass = true
  const perScorer: Record<string, number | null> = {}
  for (const s of SCORERS) {
    const v = s.score(m, ctx)
    perScorer[s.name] = v
    if (v === null) continue
    if (s.weight === HARD_FILTER_WEIGHT) {
      if (v < 1) { hardPass = false; break }
      continue
    }
    const w = weights[s.name] ?? s.weight
    num += v * w
    den += w
  }
  if (!hardPass) return { total: null, perScorer }
  return { total: den > 0 ? num / den : null, perScorer }
}

export async function selectModel(
  input: { intent?: string; effort?: any; constraints?: Record<string, unknown> },
  opts: SelectOptions,
): Promise<Decision> {
  const { benchProvider, config } = opts
  const agents = opts.agents ?? (await loadRegistry()).agents

  const intents: Record<string, { benchCategories: string[] }> = config.intents ?? {}
  // Only enforce the intent gate when intents are explicitly configured.
  // An empty / missing intents map means "no restrictions" — fall through to
  // default model selection so that --agent auto works without a config file.
  if (input.intent && Object.keys(intents).length > 0 && !intents[input.intent]) {
    throw new BlockerError('unknown-intent', { intent: input.intent, known: Object.keys(intents) })
  }

  const availability = new Map<string, boolean>()
  for (const a of agents) availability.set(a.name, await runCheck(a.checkAvailable))
  if (![...availability.values()].some(Boolean)) {
    throw new BlockerError('no-agents-available', { configured: agents.length })
  }

  const quotaCache = await loadQuotaCache()
  const quota = new Map<string, boolean>()
  for (const a of agents) {
    const exhausted = await getCachedOrProbeQuota(a, quotaCache)
    quota.set(a.name, !exhausted)
  }

  const allModels: EnrichedModel[] = []
  for (const a of agents) {
    for (const m of a.models) {
      allModels.push({
        agent: a.name, id: m.id, effort: m.effort, intents: m.intents, benchAlias: (m as any).benchAlias,
        available: availability.get(a.name) ?? false, quotaOk: quota.get(a.name) ?? false,
        bench: null,
      })
    }
  }

  if (!allModels.some(m => m.available && m.quotaOk)) {
    throw new BlockerError('all-quota-exhausted', {})
  }

  const aliases = [...new Set(allModels.map(m => m.benchAlias ?? m.id))]
  const cache = await getBenches(benchProvider, aliases, (config.cacheTtlDays ?? 7) * 24)
  for (const m of allModels) m.bench = cache[m.benchAlias ?? m.id] ?? null

  // Compute the candidate-set max blended price so the cost scorer can normalise
  // (cheapest -> 1, most expensive -> 0). Skips models lacking pricing metadata.
  // Only considers hard-filter survivors (available + quotaOk) so that expensive
  // unavailable models don't distort the spread (Bug A fix).
  let costMax = 0
  let costMin = Infinity
  for (const m of allModels) {
    if (!m.available || !m.quotaOk) continue  // ignore hard-filtered models
    const meta: { input_price_per_m?: number; output_price_per_m?: number } | undefined = m.bench?.meta
    if (!meta) continue
    const parts: number[] = []
    if (typeof meta.input_price_per_m === 'number') parts.push(meta.input_price_per_m)
    if (typeof meta.output_price_per_m === 'number') parts.push(meta.output_price_per_m)
    if (parts.length === 0) continue
    const blended = parts.reduce((a, b) => a + b, 0) / parts.length
    if (blended > costMax) costMax = blended
    if (blended < costMin) costMin = blended
  }
  // Only pass costMax when there is genuine spread so the cost scorer can normalise.
  // When all priced candidates are tied (or there is only one), leave costMax undefined
  // so cost.ts falls back to the 1/(1+price) curve instead of scoring everyone 0 (Bug B fix).
  const hasPriceSpread = costMin < costMax

  const ctx: SelectionCtx = {
    intent: input.intent, effort: input.effort, constraints: input.constraints,
    intentBenchCategories: input.intent ? (intents[input.intent]?.benchCategories ?? []) : [],
    priorityRules: (config.priority?.rules ?? []) as PriorityRule[],
    costMax: hasPriceSpread ? costMax : undefined,
  }

  const weights = {
    effort: config.scorers?.effort?.weight ?? 1,
    bench: config.scorers?.bench?.weight ?? 2,
    priority: config.scorers?.priority?.weight ?? 1.5,
    cost: config.scorers?.cost?.weight ?? 1,
  }

  const scored = allModels
    .map(m => { const { total, perScorer } = scoreModelDetailed(m, ctx, weights); return { m, s: total, perScorer } })
    .filter(x => x.s !== null)
    .sort((a, b) => (b.s! - a.s!))
  if (scored.length === 0) {
    throw new BlockerError('no-candidate-survived-filters', {})
  }

  const stateVersion = await getStateVersion()
  const cacheKey = hashContext({
    intent: input.intent, effort: input.effort,
    constraints: input.constraints ?? {},
    agents: agents.map(a => `${a.name}:${a.models.map(m => m.id).sort().join(',')}`).sort(),
    benchVersions: Object.entries(cache).map(([k, v]) => `${k}@${v.fetchedAt}`).sort(),
    schemaVersion: CACHE_SCHEMA_VERSION,
    runtimeStateVersion: stateVersion,
  })
  const ttl = config.decisionCache?.ttlHours ?? 4
  // Skip cache read when pinned (pin overrides cached scorer decisions)
  if (!opts.isPinned && config.decisionCache?.enabled !== false) {
    const cached = await getFreshDecision(cacheKey, ttl)
    if (cached) {
      if (opts.runId) {
        appendEvent(opts.runId, 'task:decision', {
          runId: opts.runId,
          taskId: opts.taskId,
          threadId: opts.threadId,
          picked: { agent: cached.agent, model: cached.model },
          source: 'cache-hit',
          candidates: [],
          weights,
        }, opts.threadId)
      }
      return cached
    }
  }

  const candidates = scored.map(({ m, s, perScorer }) => ({
    agent: m.agent,
    model: m.id,
    totalScore: s!,
    scores: perScorer,
  }))

  const top1 = scored[0].m
  const fallback: Decision = {
    agent: top1.agent, model: top1.id,
    reason: 'deterministic-fallback',
    source: 'deterministic-fallback',
  }
  // Skip cache write when pinned (pin decision is transient, don't pollute cache)
  if (!opts.isPinned) {
    await putDecision(cacheKey, fallback)
  }

  if (opts.runId) {
    appendEvent(opts.runId, 'task:decision', {
      runId: opts.runId,
      taskId: opts.taskId,
      threadId: opts.threadId,
      picked: { agent: fallback.agent, model: fallback.model },
      source: 'deterministic-fallback',
      candidates,
      weights,
    }, opts.threadId)
  }

  return fallback
}
