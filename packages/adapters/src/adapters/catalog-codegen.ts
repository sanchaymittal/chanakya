// Pure helpers behind the `cnk catalog` command: validate an agent-supplied
// catalog patch, merge it over the built-in catalog, and serialize the result
// back into the `catalog-data.ts` source module. No I/O here — the command
// owns reading stdin and writing the file (see packages/daemon/src/cli/catalog.ts).
import { SUPPORTED_ADAPTERS, type AdapterName } from './index.js'
import {
  EFFORT_ORDER,
  type AdapterModelCatalogEntry,
  type AdapterModelProfile,
  type ModelEffort,
} from './catalog.js'

/** Per-adapter patch: same shape as a runtime override entry. */
export interface CatalogPatchEntry {
  defaultModel?: string
  models?: readonly AdapterModelProfile[]
}

/** Patch map keyed by adapter name. Only the listed adapters are changed. */
export type CatalogPatch = Partial<Record<string, CatalogPatchEntry>>

export interface CatalogValidation {
  ok: boolean
  errors: string[]
}

const EFFORTS = new Set<string>(EFFORT_ORDER)
const ADAPTERS = new Set<string>(SUPPORTED_ADAPTERS)

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * Validate the SHAPE of an agent-supplied patch. Returns every problem found
 * (not just the first) so the agent can fix them in one pass. Does NOT check
 * the defaultModel-in-models invariant — that is checked on the merged result
 * by {@link validateCatalog}, since a patch may touch only one of the two.
 */
export function validateCatalogPatch(patch: unknown): CatalogValidation {
  const errors: string[] = []
  if (!isRecord(patch)) {
    return { ok: false, errors: ['patch must be a JSON object keyed by adapter name'] }
  }
  for (const [agent, entry] of Object.entries(patch)) {
    if (!ADAPTERS.has(agent)) {
      errors.push(`unknown adapter "${agent}" (expected one of: ${[...ADAPTERS].join(', ')})`)
      continue
    }
    if (!isRecord(entry)) {
      errors.push(`${agent}: entry must be an object`)
      continue
    }
    if ('defaultModel' in entry) {
      const dm = entry.defaultModel
      if (typeof dm !== 'string' || dm.length === 0) {
        errors.push(`${agent}.defaultModel must be a non-empty string`)
      }
    }
    if ('models' in entry) {
      const models = entry.models
      if (!Array.isArray(models)) {
        errors.push(`${agent}.models must be an array`)
      } else {
        models.forEach((m, i) => {
          if (!isRecord(m)) {
            errors.push(`${agent}.models[${i}] must be an object`)
            return
          }
          if (typeof m.id !== 'string' || m.id.length === 0) {
            errors.push(`${agent}.models[${i}].id must be a non-empty string`)
          }
          if (typeof m.effort !== 'string' || !EFFORTS.has(m.effort)) {
            errors.push(`${agent}.models[${i}].effort must be one of: ${[...EFFORTS].join(', ')}`)
          }
          if ('autoSelect' in m && typeof m.autoSelect !== 'boolean') {
            errors.push(`${agent}.models[${i}].autoSelect must be a boolean when present`)
          }
        })
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

/**
 * Merge a (validated) patch over a base catalog. Pure — never mutates `base`.
 * Per adapter present in the patch: `defaultModel` and/or `models` replace the
 * built-in values; an omitted field keeps the built-in. Adapters absent from
 * the patch are carried through unchanged.
 */
export function applyCatalogPatch(
  base: Record<AdapterName, AdapterModelCatalogEntry>,
  patch: CatalogPatch,
): Record<AdapterName, AdapterModelCatalogEntry> {
  const out = {} as Record<AdapterName, AdapterModelCatalogEntry>
  for (const agent of SUPPORTED_ADAPTERS) {
    const baseEntry = base[agent]
    const p = patch[agent]
    if (!p) {
      out[agent] = baseEntry
      continue
    }
    const models = p.models !== undefined
      ? p.models.map(normalizeModel)
      : baseEntry.models
    const defaultModel = p.defaultModel !== undefined ? p.defaultModel : baseEntry.defaultModel
    out[agent] = defaultModel === undefined ? { models } : { defaultModel, models }
  }
  return out
}

function normalizeModel(m: AdapterModelProfile): AdapterModelProfile {
  const profile: AdapterModelProfile = { id: m.id, effort: m.effort }
  if (typeof m.autoSelect === 'boolean') profile.autoSelect = m.autoSelect
  return profile
}

/**
 * Invariant check on a fully-merged catalog: when an adapter pins a
 * `defaultModel`, that id must appear in its own `models` list. Mirrors the
 * assertion in model-catalog.test.ts so a generated catalog stays loadable.
 */
export function validateCatalog(catalog: Record<AdapterName, AdapterModelCatalogEntry>): CatalogValidation {
  const errors: string[] = []
  for (const agent of SUPPORTED_ADAPTERS) {
    const entry = catalog[agent]
    if (entry.defaultModel === undefined) continue
    const ids = new Set(entry.models.map((m) => m.id))
    if (!ids.has(entry.defaultModel)) {
      errors.push(
        `${agent}.defaultModel "${entry.defaultModel}" is not in its models list ` +
          `(${[...ids].join(', ') || 'empty'}) — add it or change the default`,
      )
    }
  }
  return { ok: errors.length === 0, errors }
}

// --- serialization ------------------------------------------------------------

const PREAMBLE = `// AUTO-GENERATED model catalog data. Maintained by the \`cnk catalog\` command.
//
// To update: run \`cnk catalog\` to print the current catalog, assign the latest
// models per adapter to effort tiers, then \`cnk catalog --set <json>\` to
// regenerate this file. Run \`npm run build\` afterwards — the built-in catalog
// is compiled into dist, so the change does not take effect until rebuilt.
//
// Hand edits are allowed but may be overwritten by the next \`cnk catalog --set\`.
import type { AdapterName } from './index.js'
import type { AdapterModelCatalogEntry } from './catalog.js'

/**
 * Built-in model catalog for cnk dispatch-time routing.
 *
 * This is the canonical, in-code default. It can be overridden at runtime by a
 * JSON file (see {@link loadCatalogOverride}) so operators can patch model
 * drift without forking the source. Resolver functions read the *merged*
 * catalog via {@link getAdapterModelCatalog}, never this constant directly.
 *
 * Antigravity CLI is the preferred Google-backed subagent path now that Gemini
 * CLI is transitioning out of consumer support. Other adapters keep
 * deterministic defaults for callers that still pin them.
 */`

/** Single-quoted JS string literal with the escaping the file style uses. */
function sq(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

/** Bare object key when it is a valid identifier, else a quoted key. */
function objKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : sq(name)
}

function serializeModel(m: AdapterModelProfile): string {
  const parts = [`id: ${sq(m.id)}`, `effort: ${sq(m.effort as ModelEffort)}`]
  if (m.autoSelect !== undefined) parts.push(`autoSelect: ${m.autoSelect}`)
  return `      { ${parts.join(', ')} },`
}

function serializeEntry(agent: AdapterName, entry: AdapterModelCatalogEntry): string {
  const lines: string[] = [`  ${objKey(agent)}: {`]
  if (entry.defaultModel !== undefined) lines.push(`    defaultModel: ${sq(entry.defaultModel)},`)
  if (entry.models.length === 0) {
    lines.push('    models: [],')
  } else {
    lines.push('    models: [')
    for (const m of entry.models) lines.push(serializeModel(m))
    lines.push('    ],')
  }
  lines.push('  },')
  return lines.join('\n')
}

/**
 * Render the complete `catalog-data.ts` source for a catalog. Adapters are
 * emitted in {@link SUPPORTED_ADAPTERS} order so output is deterministic. The
 * result ends with a trailing newline.
 */
export function serializeCatalogModule(catalog: Record<AdapterName, AdapterModelCatalogEntry>): string {
  const body = SUPPORTED_ADAPTERS.map((agent) => serializeEntry(agent, catalog[agent])).join('\n')
  return `${PREAMBLE}\nexport const BUILTIN_ADAPTER_MODEL_CATALOG: Record<AdapterName, AdapterModelCatalogEntry> = {\n${body}\n}\n`
}
