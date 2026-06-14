import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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

export const EFFORT_ORDER: readonly ModelEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export type AdapterEffortMap = Partial<Record<ModelEffort, string>>

export interface AdapterModelCatalogSummary {
  agent: AdapterName
  defaultModel?: string
  efforts: AdapterEffortMap
  models: readonly string[]
  autoSelectModels: readonly string[]
  manualOnlyModels: readonly string[]
}

/**
 * Built-in model catalog for cnk dispatch-time routing.
 *
 * This is the canonical, in-code default. It can be overridden at runtime by a
 * JSON file (see {@link loadCatalogOverride}) so operators can patch model
 * drift without forking the source. Resolver functions read the *merged*
 * catalog via {@link getAdapterModelCatalog}, never this constant directly.
 *
 * Gemini + Antigravity are the preferred subagent backends right now, so
 * their defaults intentionally bias toward those providers instead of Claude.
 * Other adapters keep deterministic defaults for callers that still pin them.
 */
export const BUILTIN_ADAPTER_MODEL_CATALOG: Record<AdapterName, AdapterModelCatalogEntry> = {
  aider: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'gpt-5', effort: 'high', autoSelect: false },
    ],
  },
  amp: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'configured', effort: 'high' },
    ],
  },
  antigravity: {
    defaultModel: 'antigravity-gemini-3.5-flash-medium',
    models: [
      { id: 'antigravity-gemini-3.5-flash-low', effort: 'low' },
      { id: 'antigravity-gemini-3.5-flash-medium', effort: 'medium' },
      { id: 'antigravity-gemini-3.5-flash-high', effort: 'high' },
      { id: 'antigravity-gemini-3.5-flash-high', effort: 'xhigh' },
      { id: 'antigravity-gemini-3-flash', effort: 'low', autoSelect: false },
      { id: 'antigravity-gemini-3.1-pro-low', effort: 'medium', autoSelect: false },
      { id: 'antigravity-gemini-3.1-pro-high', effort: 'xhigh', autoSelect: false },
      { id: 'antigravity-gpt-oss-120b', effort: 'high', autoSelect: false },
      { id: 'antigravity-claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'antigravity-claude-opus-4-6-thinking', effort: 'max', autoSelect: false },
    ],
  },
  auggie: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'sonnet', effort: 'high', autoSelect: false },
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
    defaultModel: 'gpt-5.5',
    models: [
      { id: 'gpt-4o', effort: 'low' },
      { id: 'gpt-4.1', effort: 'medium' },
      { id: 'gpt-5', effort: 'high' },
      { id: 'gpt-5.4', effort: 'xhigh' },
      { id: 'gpt-5.5', effort: 'max' },
      { id: 'o3', effort: 'max', autoSelect: false },
    ],
  },
  cursor: {
    defaultModel: 'auto',
    models: [
      { id: 'auto', effort: 'low' },
      { id: 'auto', effort: 'medium' },
      { id: 'gpt-5', effort: 'high', autoSelect: false },
    ],
  },
  gemini: {
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', effort: 'low' },
      { id: 'gemini-2.5-flash', effort: 'medium' },
      { id: 'gemini-2.5-pro', effort: 'high' },
      { id: 'gemini-2.5-pro', effort: 'xhigh' },
      { id: 'gemini-3.5-flash', effort: 'low', autoSelect: false },
      { id: 'gemini-3.5-pro', effort: 'high', autoSelect: false },
    ],
  },
  goose: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'claude-4-sonnet', effort: 'high', autoSelect: false },
    ],
  },
  mock: {
    models: [],
  },
  mimo: {
    defaultModel: 'mimo/mimo-auto',
    models: [
      { id: 'mimo/mimo-auto', effort: 'low' },
      { id: 'mimo/mimo-auto', effort: 'medium' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'high' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'xhigh' },
      { id: 'mimo/mimo-v2.5-pro', effort: 'max' },
      { id: 'xiaomimimo/mimo-v2-flash', effort: 'low', autoSelect: false },
    ],
  },
  opencode: {
    defaultModel: 'opencode/nemotron-3-super-free',
    models: [
      { id: 'opencode/nemotron-3-super-free', effort: 'low' },
      { id: 'opencode/deepseek-v4-flash-free', effort: 'medium', autoSelect: false },
      { id: 'opencode/minimax-m2.7', effort: 'medium', autoSelect: false },
      { id: 'opencode/gemini-3.1-pro', effort: 'high', autoSelect: false },
      { id: 'opencode/gpt-5.5', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/gpt-5.4', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/gpt-5.3-codex', effort: 'xhigh', autoSelect: false },
      { id: 'opencode/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'opencode/claude-opus-4-7', effort: 'max', autoSelect: false },
      { id: 'opencode/claude-haiku-4-5', effort: 'medium', autoSelect: false },
      { id: 'anthropic/claude-sonnet-4-6', effort: 'high', autoSelect: false },
      { id: 'openai/gpt-4.1', effort: 'medium', autoSelect: false },
    ],
  },
  openhands: {
    defaultModel: 'configured',
    models: [
      { id: 'configured', effort: 'low' },
      { id: 'configured', effort: 'medium' },
      { id: 'gpt-4o', effort: 'high', autoSelect: false },
      { id: 'claude-sonnet-4-5-20250929', effort: 'high', autoSelect: false },
    ],
  },
  qwen: {
    defaultModel: 'qwen3-coder-plus',
    models: [
      { id: 'qwen3-coder-plus', effort: 'low' },
      { id: 'qwen3-coder-plus', effort: 'medium' },
      { id: 'qwen3-coder-plus', effort: 'high' },
      { id: 'qwen3.6-plus', effort: 'xhigh', autoSelect: false },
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

// ---------------------------------------------------------------------------
// Runtime override
//
// The built-in catalog is canonical but model availability drifts per
// provider. Rather than force a source change for each drift, cnk merges an
// optional JSON override (`$CNK_CATALOG`, default `~/.cnk/catalog.json`) over
// the built-in. JSON only — no code is executed — so an untrusted override
// file cannot run in the daemon. Per adapter the override may change the
// `defaultModel` and/or fully replace the `models` list.
// ---------------------------------------------------------------------------

export interface AdapterModelCatalogOverrideEntry {
  defaultModel?: string
  models?: readonly AdapterModelProfile[]
}

/** Override map keyed by adapter name. Unknown keys are ignored. */
export type AdapterModelCatalogOverride = Partial<Record<string, AdapterModelCatalogOverrideEntry>>

/** Resolved override file path: `$CNK_CATALOG`, else `~/.cnk/catalog.json`. */
export function catalogOverridePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.CNK_CATALOG?.trim()
  if (explicit) return explicit
  const home = env.HOME?.trim() || homedir()
  return join(home, '.cnk', 'catalog.json')
}

/**
 * Read + parse the override file. Returns null when the file is absent or
 * unparseable (a malformed override must never crash routing — it falls back
 * to the built-in catalog with a warning).
 */
export function loadCatalogOverride(opts: {
  env?: NodeJS.ProcessEnv
  readFile?: (path: string) => string
} = {}): AdapterModelCatalogOverride | null {
  const env = opts.env ?? process.env
  const readFile = opts.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const path = catalogOverridePath(env)

  let raw: string
  try {
    raw = readFile(path)
  } catch {
    return null // absent override is the common case
  }

  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`[cnk] ignoring catalog override at ${path}: expected a JSON object`)
      return null
    }
    return parsed as AdapterModelCatalogOverride
  } catch (err) {
    console.warn(`[cnk] ignoring invalid catalog override at ${path}: ${(err as Error).message}`)
    return null
  }
}

function sanitizeOverrideModels(models: unknown): AdapterModelProfile[] {
  if (!Array.isArray(models)) return [] // non-array (e.g. a string or map) → no valid models
  const efforts = new Set<string>(EFFORT_ORDER)
  const clean: AdapterModelProfile[] = []
  for (const m of models) {
    if (!m || typeof m.id !== 'string' || m.id.length === 0) continue
    if (typeof m.effort !== 'string' || !efforts.has(m.effort)) continue
    const profile: AdapterModelProfile = { id: m.id, effort: m.effort }
    // Only honor an explicit boolean; a JSON string "false" must not read as truthy.
    if (typeof m.autoSelect === 'boolean') profile.autoSelect = m.autoSelect
    clean.push(profile)
  }
  return clean
}

/**
 * Deep-merge an override over a base catalog. Pure — never mutates `base`.
 * Per adapter: `defaultModel` is taken from the override when present; `models`
 * fully replaces the built-in list (after dropping invalid entries). Unknown
 * adapter keys in the override are ignored.
 */
export function mergeCatalogOverride(
  base: Record<AdapterName, AdapterModelCatalogEntry>,
  override: AdapterModelCatalogOverride | null | undefined,
): Record<AdapterName, AdapterModelCatalogEntry> {
  const merged = {} as Record<AdapterName, AdapterModelCatalogEntry>
  for (const agent of SUPPORTED_ADAPTERS) {
    const baseEntry = base[agent]
    const ov = override?.[agent]
    if (!ov) {
      merged[agent] = baseEntry
      continue
    }
    let models = baseEntry.models
    if (ov.models !== undefined) {
      const sanitized = sanitizeOverrideModels(ov.models)
      if (sanitized.length === 0) {
        console.warn(`[cnk] catalog override for "${agent}" has no valid models; keeping built-in`)
      } else {
        models = sanitized
      }
    }
    let defaultModel = baseEntry.defaultModel
    const rawDefault = ov.defaultModel as unknown
    if (rawDefault !== undefined) {
      if (typeof rawDefault === 'string' && rawDefault.length > 0) {
        defaultModel = rawDefault
      } else {
        console.warn(`[cnk] catalog override for "${agent}" has an invalid defaultModel; keeping built-in`)
      }
    }
    merged[agent] = { defaultModel, models }
  }
  return merged
}

interface CatalogCache {
  key: string
  value: Record<AdapterName, AdapterModelCatalogEntry>
}
let catalogCache: CatalogCache | null = null

// Cache key = override path + its mtime. Editing `~/.cnk/catalog.json` (or
// re-pointing `$CNK_CATALOG`) changes the key, so a long-lived daemon picks up
// override edits on the next read without a restart, while an unchanged file
// stays cached.
function catalogCacheKey(env: NodeJS.ProcessEnv): string {
  const path = catalogOverridePath(env)
  let mtimeMs = 0
  try {
    mtimeMs = statSync(path).mtimeMs
  } catch {
    // absent override file → mtime 0
  }
  return `${path} ${mtimeMs}`
}

/**
 * The active catalog: built-in merged with the override file. Cached by
 * override path + mtime so repeated reads are cheap but edits are reflected.
 * Any failure to apply the override falls back to the built-in catalog — a
 * malformed override must never crash routing.
 */
export function getAdapterModelCatalog(): Record<AdapterName, AdapterModelCatalogEntry> {
  const key = catalogCacheKey(process.env)
  if (catalogCache && catalogCache.key === key) return catalogCache.value

  let value: Record<AdapterName, AdapterModelCatalogEntry>
  try {
    value = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, loadCatalogOverride())
  } catch (err) {
    console.warn(`[cnk] failed to apply catalog override: ${(err as Error).message}`)
    value = BUILTIN_ADAPTER_MODEL_CATALOG
  }
  catalogCache = { key, value }
  return value
}

/** Drop the cached merged catalog so the next read re-resolves the override. */
export function resetAdapterModelCatalogCache(): void {
  catalogCache = null
}

export function listModelsForAdapter(agent: AdapterName): readonly AdapterModelProfile[] {
  const models = getAdapterModelCatalog()[agent].models
  const seen = new Set<string>()
  const result: AdapterModelProfile[] = []
  for (const m of models) {
    if (!seen.has(m.id)) {
      seen.add(m.id)
      result.push(m)
    }
  }
  return result
}

export function listAdapterModelCatalog(): readonly AdapterModelCatalogSummary[] {
  return SUPPORTED_ADAPTERS.map((agent) => {
    const models = listModelsForAdapter(agent)
    const efforts: AdapterEffortMap = {}
    for (const effort of EFFORT_ORDER) {
      const model = resolveModelForEffort(agent, effort)
      if (model) efforts[effort] = model
    }

    return {
      agent,
      defaultModel: defaultModelForAdapter(agent),
      efforts,
      models: models.map((model) => model.id),
      autoSelectModels: models.filter((model) => model.autoSelect !== false).map((model) => model.id),
      manualOnlyModels: models.filter((model) => model.autoSelect === false).map((model) => model.id),
    }
  })
}

export function defaultModelForAdapter(agent: AdapterName): string | undefined {
  return getAdapterModelCatalog()[agent].defaultModel
}

export function resolveModelForEffort(
  agent: AdapterName,
  effort: ModelEffort,
): string | undefined {
  const entry = getAdapterModelCatalog()[agent]
  const candidates = entry.models.filter((model) => model.autoSelect !== false)
  if (candidates.length === 0) return entry.defaultModel

  const exact = candidates.find((model) => model.effort === effort)
  if (exact) return exact.id

  const targetIdx = EFFORT_ORDER.indexOf(effort)
  const ranked = candidates
    .map((model) => ({ model, idx: EFFORT_ORDER.indexOf(model.effort) }))
    .sort((a, b) => a.idx - b.idx)

  const atOrAbove = ranked.find((candidate) => candidate.idx >= targetIdx)
  if (atOrAbove) return atOrAbove.model.id

  return ranked[ranked.length - 1]?.model.id ?? entry.defaultModel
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

function markdownModel(model?: string): string {
  return model ? `\`${model}\`` : '-'
}

function markdownModelList(models: readonly string[]): string {
  return models.length > 0 ? models.map((model) => `\`${model}\``).join(', ') : '-'
}

export function formatAdapterModelCatalogMarkdown(): string {
  const header = '| Adapter | Default | `low` | `medium` | `high` | `xhigh` | `max` | Manual-only models |'
  const divider = '|---|---|---|---|---|---|---|---|'
  const rows = listAdapterModelCatalog().map((row) => [
    markdownModel(row.agent),
    markdownModel(row.defaultModel),
    markdownModel(row.efforts.low),
    markdownModel(row.efforts.medium),
    markdownModel(row.efforts.high),
    markdownModel(row.efforts.xhigh),
    markdownModel(row.efforts.max),
    markdownModelList(row.manualOnlyModels),
  ].join(' | '))

  return [header, divider, ...rows.map((row) => `| ${row} |`)].join('\n')
}
