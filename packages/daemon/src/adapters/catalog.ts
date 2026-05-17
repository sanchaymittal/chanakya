import { SUPPORTED_ADAPTERS, type AdapterName } from './index.js'

export type ModelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AdapterModelProfile {
  id: string
  effort: ModelEffort
  /**
   * When false, the model stays manually addressable via `--model` but is not
   * chosen by effort-based auto-routing.
   */
  autoSelect?: boolean
}

export interface AdapterModelCatalogEntry {
  defaultModel?: string
  models: readonly AdapterModelProfile[]
}

export const ADAPTER_NAMES: readonly AdapterName[] = SUPPORTED_ADAPTERS
export const EFFORT_ORDER: readonly ModelEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * Canonical model catalog for cnk dispatch-time routing.
 *
 * Gemini + Antigravity are the preferred subagent backends right now, so
 * their defaults intentionally bias toward those providers instead of Claude.
 * Other adapters keep deterministic defaults for callers that still pin them.
 */
export const ADAPTER_MODEL_CATALOG: Record<AdapterName, AdapterModelCatalogEntry> = {
  antigravity: {
    defaultModel: 'antigravity-gemini-3-flash',
    models: [
      { id: 'antigravity-gemini-3-flash', effort: 'low' },
      { id: 'antigravity-gemini-3.1-pro-low', effort: 'medium' },
      { id: 'antigravity-gpt-oss-120b', effort: 'high' },
      { id: 'antigravity-gemini-3.1-pro-high', effort: 'xhigh' },
      { id: 'antigravity-claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'antigravity-claude-opus-4-6-thinking', effort: 'max', autoSelect: false },
    ],
  },
  'claude-code': {
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { id: 'claude-haiku-4-5-20251001', effort: 'low' },
      { id: 'claude-sonnet-4-6', effort: 'medium' },
      { id: 'claude-opus-4-6', effort: 'xhigh' },
    ],
  },
  codex: {
    defaultModel: 'gpt-5.4',
    models: [
      { id: 'gpt-4o', effort: 'low' },
      { id: 'gpt-4.1', effort: 'medium' },
      { id: 'gpt-5', effort: 'high' },
      { id: 'gpt-5.4', effort: 'xhigh' },
      { id: 'o3', effort: 'max' },
    ],
  },
  gemini: {
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', effort: 'low' },
      { id: 'gemini-2.5-flash', effort: 'medium' },
      { id: 'gemini-2.5-pro', effort: 'high' },
      { id: 'gemini-2.5-pro', effort: 'xhigh' },
    ],
  },
  mock: {
    defaultModel: 'mock-model',
    models: [
      { id: 'mock-model', effort: 'low' },
    ],
  },
  opencode: {
    defaultModel: 'opencode/minimax-m2.5-free',
    models: [
      { id: 'opencode/minimax-m2.5-free', effort: 'low' },
      { id: 'opencode/minimax-m2.7', effort: 'medium' },
      { id: 'opencode/gemini-3.1-pro', effort: 'high' },
      { id: 'opencode/gpt-5.3-codex', effort: 'xhigh' },
      { id: 'opencode/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'anthropic/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'openai/gpt-4.1', effort: 'medium', autoSelect: false },
    ],
  },
}

export const PREFERRED_SUBAGENT_ADAPTERS: readonly AdapterName[] = ['gemini', 'antigravity'] as const

/**
 * Native child route capability. Start with Codex only; other adapters still
 * go through the relay path until they have a proven provider-native child
 * launch.
 */
export function supportsNativeChildRoute(agent: AdapterName): boolean {
  return agent === 'codex'
}

export function isAdapterName(adapter: string): adapter is AdapterName {
  return (SUPPORTED_ADAPTERS as readonly string[]).includes(adapter)
}

export function listModelsForAdapter(agent: AdapterName): readonly AdapterModelProfile[] {
  const seen = new Set<string>()
  return ADAPTER_MODEL_CATALOG[agent].models.filter((model) => {
    if (seen.has(model.id)) return false
    seen.add(model.id)
    return true
  })
}

export function defaultModelForAdapter(agent: AdapterName): string | undefined {
  return ADAPTER_MODEL_CATALOG[agent].defaultModel
}

export function isModelForAdapter(adapter: AdapterName, model: string): boolean {
  return listModelsForAdapter(adapter).some((entry) => entry.id === model)
}

export type RoutePreference = 'auto' | 'relay' | 'native'

export interface RouteSelection {
  routeType: 'relay' | 'native' | 'usage'
  nativeCandidate: boolean
  routePreference: RoutePreference
}

export function isNativeRouteCandidate(agent: AdapterName, parentAgent?: AdapterName): boolean {
  return parentAgent !== undefined && parentAgent === agent && supportsNativeChildRoute(agent)
}

export function selectRouteType(args: {
  agent: AdapterName
  parentAgent?: AdapterName
  routePreference?: RoutePreference
}): RouteSelection {
  const routePreference = args.routePreference ?? 'auto'
  const nativeCandidate = isNativeRouteCandidate(args.agent, args.parentAgent)

  if (routePreference === 'relay') {
    return { routeType: 'relay', nativeCandidate, routePreference }
  }

  if (routePreference === 'native') {
    if (!nativeCandidate) {
      throw new Error(
        `native route requested for ${args.parentAgent ?? 'unknown'} -> ${args.agent}, but no native child route is available`,
      )
    }
    return { routeType: 'native', nativeCandidate, routePreference }
  }

  return {
    routeType: nativeCandidate ? 'native' : 'relay',
    nativeCandidate,
    routePreference,
  }
}

export function resolveModelForEffort(
  agent: AdapterName,
  effort: ModelEffort,
): string | undefined {
  const candidates = ADAPTER_MODEL_CATALOG[agent].models.filter((model) => model.autoSelect !== false)
  if (candidates.length === 0) return ADAPTER_MODEL_CATALOG[agent].defaultModel

  const exact = candidates.find((model) => model.effort === effort)
  if (exact) return exact.id

  const targetIdx = EFFORT_ORDER.indexOf(effort)
  const ranked = candidates
    .map((model) => ({ model, idx: EFFORT_ORDER.indexOf(model.effort) }))
    .sort((a, b) => a.idx - b.idx)

  const atOrAbove = ranked.find((entry) => entry.idx >= targetIdx)
  if (atOrAbove) return atOrAbove.model.id

  return ranked[ranked.length - 1]?.model.id ?? ADAPTER_MODEL_CATALOG[agent].defaultModel
}

export function resolveDispatchModel(input: {
  agent: AdapterName
  model?: string
  effort?: ModelEffort
}): string | undefined {
  if (input.model) return input.model
  if (input.effort) return resolveModelForEffort(input.agent, input.effort)
  return defaultModelForAdapter(input.agent)
}
