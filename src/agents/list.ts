import { exec } from 'child_process'
import { loadRegistry, EFFORT_ORDER } from './registry'
import { loadQuotaCache, getCachedOrProbeQuota } from './quota'
import type { Effort, Intent } from './registry'

export interface ListedModel {
  agent: string
  model: string
  effort: Effort
  intents: Intent[]
  available: boolean
  quotaOk: boolean
}

function checkAvailable(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    exec(cmd, (err) => resolve(!err))
  })
}

function effortDistance(a: Effort, b: Effort): number {
  return Math.abs(EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
}

export async function listModels(opts: {
  intent?: string
  effort?: Effort
}): Promise<ListedModel[]> {
  const registry = await loadRegistry()
  const cache = await loadQuotaCache()

  const results: (ListedModel & { _idx: number })[] = []
  let idx = 0

  for (const agent of registry.agents) {
    const available = await checkAvailable(agent.checkAvailable)
    const exhausted = available ? await getCachedOrProbeQuota(agent, cache) : true

    for (const model of agent.models) {
      if (opts.intent && !model.intents.includes(opts.intent as Intent)) {
        idx++
        continue
      }
      results.push({
        agent: agent.name,
        model: model.id,
        effort: model.effort,
        intents: model.intents,
        available,
        quotaOk: !exhausted,
        _idx: idx++,
      })
    }
  }

  results.sort((a, b) => {
    // 1. available + quotaOk first
    const aOk = a.available && a.quotaOk ? 0 : a.available ? 1 : 2
    const bOk = b.available && b.quotaOk ? 0 : b.available ? 1 : 2
    if (aOk !== bOk) return aOk - bOk
    // 2. effort distance (exact match = 0 distance)
    if (opts.effort) {
      const aDist = effortDistance(a.effort, opts.effort)
      const bDist = effortDistance(b.effort, opts.effort)
      if (aDist !== bDist) return aDist - bDist
    }
    // 3. preserve JSON order
    return a._idx - b._idx
  })

  return results.map(({ _idx: _i, ...r }) => r)
}
