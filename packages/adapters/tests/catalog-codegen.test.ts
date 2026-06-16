import { describe, expect, it } from 'vitest'
import {
  applyCatalogPatch,
  serializeCatalogModule,
  validateCatalog,
  validateCatalogPatch,
} from '../src/adapters/catalog-codegen.js'
import { BUILTIN_ADAPTER_MODEL_CATALOG } from '../src/adapters/catalog-data.js'
import type { AdapterModelCatalogEntry, AdapterName } from '../src/adapters/catalog.js'

/** Evaluate the object literal embedded in a serialized catalog-data.ts. */
function evalCatalogLiteral(src: string): unknown {
  const fromEq = src.slice(src.indexOf('= {') + 2)
  const literal = fromEq.slice(0, fromEq.lastIndexOf('}') + 1)
  return Function(`return (${literal})`)()
}

const BUILTIN = BUILTIN_ADAPTER_MODEL_CATALOG

describe('validateCatalogPatch', () => {
  it('rejects a non-object', () => {
    expect(validateCatalogPatch([]).ok).toBe(false)
    expect(validateCatalogPatch('x').ok).toBe(false)
    expect(validateCatalogPatch(null).ok).toBe(false)
  })

  it('rejects an unknown adapter name', () => {
    const r = validateCatalogPatch({ nope: { defaultModel: 'x' } })
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toContain('unknown adapter "nope"')
  })

  it('rejects a bad effort tier', () => {
    const r = validateCatalogPatch({ codex: { models: [{ id: 'x', effort: 'turbo' }] } })
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toContain('effort must be one of')
  })

  it('rejects an empty model id and a non-boolean autoSelect', () => {
    expect(validateCatalogPatch({ codex: { models: [{ id: '', effort: 'low' }] } }).ok).toBe(false)
    expect(
      validateCatalogPatch({ codex: { models: [{ id: 'x', effort: 'low', autoSelect: 'no' }] } }).ok,
    ).toBe(false)
  })

  it('rejects a non-string defaultModel', () => {
    expect(validateCatalogPatch({ codex: { defaultModel: 123 } }).ok).toBe(false)
  })

  it('accepts a full and a partial patch', () => {
    expect(validateCatalogPatch({ codex: { defaultModel: 'gpt-5', models: [{ id: 'gpt-5', effort: 'max' }] } }).ok).toBe(true)
    expect(validateCatalogPatch({ codex: { defaultModel: 'gpt-5' } }).ok).toBe(true)
    expect(validateCatalogPatch({ codex: { models: [{ id: 'gpt-5', effort: 'max', autoSelect: false }] } }).ok).toBe(true)
    expect(validateCatalogPatch({}).ok).toBe(true)
  })
})

describe('applyCatalogPatch', () => {
  it('is a no-op for an empty patch', () => {
    expect(applyCatalogPatch(BUILTIN, {})).toEqual(BUILTIN)
  })

  it('replaces defaultModel only, keeping the built-in models', () => {
    const out = applyCatalogPatch(BUILTIN, { gemini: { defaultModel: 'gemini-2.5-pro' } })
    expect(out.gemini.defaultModel).toBe('gemini-2.5-pro')
    expect(out.gemini.models).toEqual(BUILTIN.gemini.models)
  })

  it('replaces models only, keeping the built-in defaultModel', () => {
    const out = applyCatalogPatch(BUILTIN, { qwen: { models: [{ id: 'qwen3-coder-plus', effort: 'low' }] } })
    expect(out.qwen.defaultModel).toBe(BUILTIN.qwen.defaultModel)
    expect(out.qwen.models).toEqual([{ id: 'qwen3-coder-plus', effort: 'low' }])
  })

  it('carries through adapters absent from the patch', () => {
    const out = applyCatalogPatch(BUILTIN, { codex: { defaultModel: 'gpt-5' } })
    expect(out.gemini).toEqual(BUILTIN.gemini)
  })

  it('does not mutate the base catalog', () => {
    const before = BUILTIN.codex.defaultModel
    applyCatalogPatch(BUILTIN, { codex: { defaultModel: 'mutated' } })
    expect(BUILTIN.codex.defaultModel).toBe(before)
  })
})

describe('validateCatalog (merged invariant)', () => {
  it('passes for the built-in catalog', () => {
    expect(validateCatalog(BUILTIN).ok).toBe(true)
  })

  it('fails when a defaultModel is not in its models list', () => {
    const bad = applyCatalogPatch(BUILTIN, {
      opencode: { defaultModel: 'ghost', models: [{ id: 'real', effort: 'low' }] },
    })
    const r = validateCatalog(bad)
    expect(r.ok).toBe(false)
    expect(r.errors.join(' ')).toContain('opencode.defaultModel "ghost"')
  })
})

describe('serializeCatalogModule', () => {
  it('is deterministic', () => {
    expect(serializeCatalogModule(BUILTIN)).toBe(serializeCatalogModule(BUILTIN))
  })

  it('round-trips: the emitted literal equals the input catalog', () => {
    const literal = evalCatalogLiteral(serializeCatalogModule(BUILTIN)) as Record<AdapterName, AdapterModelCatalogEntry>
    expect(literal).toEqual(BUILTIN)
  })

  it('quotes the hyphenated claude-code key and leaves bare keys unquoted', () => {
    const src = serializeCatalogModule(BUILTIN)
    expect(src).toContain("'claude-code': {")
    expect(src).toContain('codex: {')
  })

  it('emits an empty models array for mock and omits autoSelect when absent', () => {
    const src = serializeCatalogModule(BUILTIN)
    expect(src).toContain('models: [],')
    expect(src).toContain("{ id: 'configured', effort: 'low' },")
    expect(src).toContain("autoSelect: false }")
  })

  it('emits a parseable, generated-header module', () => {
    const src = serializeCatalogModule(BUILTIN)
    expect(src.startsWith('// AUTO-GENERATED')).toBe(true)
    expect(src).toContain('export const BUILTIN_ADAPTER_MODEL_CATALOG')
    expect(src.endsWith('}\n')).toBe(true)
  })
})
