// Adapted from https://github.com/getagentseal/codeburn (MIT) — see LICENSE-codeburn.md

import snapshotData from './pricing.json'

export type ModelCosts = {
  inputCostPerToken: number
  outputCostPerToken: number
  cacheWriteCostPerToken: number
  cacheReadCostPerToken: number
  webSearchCostPerRequest: number
  fastMultiplier: number
}

type SnapshotEntry = [number, number, number | null, number | null]

const WEB_SEARCH_COST = 0.01

const FAST_MULTIPLIERS: Record<string, number> = {
  'claude-opus-4-7': 6,
  'claude-opus-4-6': 6,
}

function loadSnapshot(): Map<string, ModelCosts> {
  const map = new Map<string, ModelCosts>()
  for (const [name, raw] of Object.entries(snapshotData as unknown as Record<string, SnapshotEntry>)) {
    const [input, output, cacheWrite, cacheRead] = raw
    map.set(name, {
      inputCostPerToken: input,
      outputCostPerToken: output,
      cacheWriteCostPerToken: cacheWrite ?? input * 1.25,
      cacheReadCostPerToken: cacheRead ?? input * 0.1,
      webSearchCostPerRequest: WEB_SEARCH_COST,
      fastMultiplier: FAST_MULTIPLIERS[name] ?? 1,
    })
  }
  return map
}

const pricingCache: Map<string, ModelCosts> = loadSnapshot()

const BUILTIN_ALIASES: Record<string, string> = {
  'anthropic--claude-4.6-opus':   'claude-opus-4-6',
  'anthropic--claude-4.6-sonnet': 'claude-sonnet-4-6',
  'anthropic--claude-4.5-opus':   'claude-opus-4-5',
  'anthropic--claude-4.5-sonnet': 'claude-sonnet-4-5',
  'anthropic--claude-4.5-haiku':  'claude-haiku-4-5',
}

function getCanonicalName(model: string): string {
  return model
    .replace(/@.*$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/^[^/]+\//, '')
}

function resolveAlias(model: string): string {
  if (Object.hasOwn(BUILTIN_ALIASES, model)) return BUILTIN_ALIASES[model]!
  return model
}

export function getModelCosts(model: string): ModelCosts | null {
  const withPrefix = model.replace(/@.*$/, '').replace(/-\d{8}$/, '')
  if (pricingCache.has(withPrefix)) return pricingCache.get(withPrefix)!

  const canonical = resolveAlias(getCanonicalName(model))
  if (pricingCache.has(canonical)) return pricingCache.get(canonical)!

  for (const [key, costs] of pricingCache) {
    if (canonical.startsWith(key + '-') || canonical === key) return costs
  }

  return null
}

export function calculateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheCreationTokens: number,
  cacheReadTokens: number,
  webSearchRequests: number,
  speed: 'standard' | 'fast' = 'standard',
): number {
  const costs = getModelCosts(model)
  if (!costs) return 0

  const multiplier = speed === 'fast' ? costs.fastMultiplier : 1

  return multiplier * (
    inputTokens * costs.inputCostPerToken +
    outputTokens * costs.outputCostPerToken +
    cacheCreationTokens * costs.cacheWriteCostPerToken +
    cacheReadTokens * costs.cacheReadCostPerToken +
    webSearchRequests * costs.webSearchCostPerRequest
  )
}

const SHORT_NAMES: Record<string, string> = {
  'claude-opus-4-7': 'Opus 4.7',
  'claude-opus-4-6': 'Opus 4.6',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-sonnet-4-6': 'Sonnet 4.6',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'claude-3-5-sonnet': 'Sonnet 3.5',
  'claude-3-5-haiku': 'Haiku 3.5',
  'claude-3-7-sonnet': 'Sonnet 3.7',
  'gemini-3-flash-preview': 'Gemini 3 Flash',
  'gemini-3.0-flash-preview': 'Gemini 3.0 Flash',
  'gemini-3.1-pro-preview': 'Gemini 3.1 Pro',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.0-flash': 'Gemini 2.0 Flash',
}

export function getShortModelName(model: string): string {
  const canonical = resolveAlias(getCanonicalName(model))
  for (const [key, name] of Object.entries(SHORT_NAMES)) {
    if (canonical.startsWith(key)) return name
  }
  return canonical
}
