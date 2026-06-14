import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_ADAPTER_MODEL_CATALOG,
  catalogOverridePath,
  defaultModelForAdapter,
  getAdapterModelCatalog,
  listModelsForAdapter,
  loadCatalogOverride,
  mergeCatalogOverride,
  resetAdapterModelCatalogCache,
  resolveModelForEffort,
} from '../src/adapters/catalog.js'

describe('catalog override', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'cnk-catalog-'))
    delete process.env.CNK_CATALOG
    resetAdapterModelCatalogCache()
  })

  afterEach(() => {
    delete process.env.CNK_CATALOG
    resetAdapterModelCatalogCache()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('resolves the override path from CNK_CATALOG, then ~/.cnk/catalog.json', () => {
    expect(catalogOverridePath({ CNK_CATALOG: '/x/y.json' } as NodeJS.ProcessEnv)).toBe('/x/y.json')
    expect(catalogOverridePath({ HOME: '/home/u' } as NodeJS.ProcessEnv)).toBe('/home/u/.cnk/catalog.json')
  })

  it('returns null and uses built-in when no override file exists', () => {
    const got = loadCatalogOverride({
      env: {} as NodeJS.ProcessEnv,
      readFile: () => {
        throw new Error('ENOENT')
      },
    })
    expect(got).toBeNull()
    expect(mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, null)).toEqual(BUILTIN_ADAPTER_MODEL_CATALOG)
  })

  it('returns null on invalid JSON', () => {
    const got = loadCatalogOverride({
      env: { CNK_CATALOG: '/whatever.json' } as NodeJS.ProcessEnv,
      readFile: () => '{ not valid json',
    })
    expect(got).toBeNull()
  })

  it('returns null when the override is not a JSON object', () => {
    const got = loadCatalogOverride({
      env: { CNK_CATALOG: '/whatever.json' } as NodeJS.ProcessEnv,
      readFile: () => '["array","not","object"]',
    })
    expect(got).toBeNull()
  })

  it('overrides defaultModel only, keeping built-in models — without mutating the built-in', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: { defaultModel: 'gpt-custom' },
    })
    expect(merged.codex.defaultModel).toBe('gpt-custom')
    expect(merged.codex.models).toEqual(BUILTIN_ADAPTER_MODEL_CATALOG.codex.models)
    // built-in must be untouched
    expect(BUILTIN_ADAPTER_MODEL_CATALOG.codex.defaultModel).toBe('gpt-5.5')
  })

  it('fully replaces a per-adapter model list when override provides models', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: {
        defaultModel: 'gpt-6',
        models: [
          { id: 'gpt-6', effort: 'max' },
          { id: 'gpt-6-mini', effort: 'low' },
        ],
      },
    })
    expect(merged.codex.models.map((m) => m.id)).toEqual(['gpt-6', 'gpt-6-mini'])
  })

  it('ignores unknown adapter keys', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      not_an_adapter: { defaultModel: 'x' },
    })
    expect((merged as Record<string, unknown>).not_an_adapter).toBeUndefined()
    expect(Object.keys(merged).sort()).toEqual(Object.keys(BUILTIN_ADAPTER_MODEL_CATALOG).sort())
  })

  it('drops invalid override model entries (bad id or effort)', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: {
        models: [
          { id: 'ok', effort: 'high' },
          { id: '', effort: 'high' } as never,
          { id: 'bad-effort', effort: 'nope' } as never,
        ],
      },
    })
    expect(merged.codex.models.map((m) => m.id)).toEqual(['ok'])
  })

  it('keeps built-in models when an override provides only invalid models', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: { models: [{ id: 'x', effort: 'nope' } as never] },
    })
    expect(merged.codex.models).toEqual(BUILTIN_ADAPTER_MODEL_CATALOG.codex.models)
  })

  it('routes resolver functions through a CNK_CATALOG override file end-to-end', () => {
    const p = join(tmp, 'catalog.json')
    writeFileSync(
      p,
      JSON.stringify({ codex: { defaultModel: 'gpt-9', models: [{ id: 'gpt-9', effort: 'max' }] } }),
    )
    process.env.CNK_CATALOG = p
    resetAdapterModelCatalogCache()

    expect(getAdapterModelCatalog().codex.defaultModel).toBe('gpt-9')
    expect(defaultModelForAdapter('codex')).toBe('gpt-9')
    expect(resolveModelForEffort('codex', 'max')).toBe('gpt-9')
    expect(listModelsForAdapter('codex').map((m) => m.id)).toEqual(['gpt-9'])
    // an un-overridden adapter still resolves from the built-in
    expect(defaultModelForAdapter('gemini')).toBe('gemini-2.5-flash')
  })

  it('keeps built-in models when override.models is not an array', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: { models: 'gpt-5' as never },
    })
    expect(merged.codex.models).toEqual(BUILTIN_ADAPTER_MODEL_CATALOG.codex.models)
  })

  it('keeps built-in defaultModel when override.defaultModel is not a non-empty string', () => {
    const num = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: { defaultModel: 123 as never },
    })
    expect(num.codex.defaultModel).toBe('gpt-5.5')
    const empty = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: { defaultModel: '' },
    })
    expect(empty.codex.defaultModel).toBe('gpt-5.5')
  })

  it('honors a literal boolean autoSelect=false and drops a non-boolean autoSelect', () => {
    const merged = mergeCatalogOverride(BUILTIN_ADAPTER_MODEL_CATALOG, {
      codex: {
        models: [
          { id: 'manual-only', effort: 'high', autoSelect: false },
          { id: 'typo', effort: 'low', autoSelect: 'false' as never },
        ],
      },
    })
    const manual = merged.codex.models.find((m) => m.id === 'manual-only')
    const typo = merged.codex.models.find((m) => m.id === 'typo')
    expect(manual?.autoSelect).toBe(false)
    // a non-boolean autoSelect is dropped (never leaks a string into a boolean field)
    expect(typo && 'autoSelect' in typo).toBe(false)
  })

  it('falls back to the built-in catalog when the override file is malformed JSON', () => {
    const p = join(tmp, 'catalog.json')
    writeFileSync(p, '{ this is : not json')
    process.env.CNK_CATALOG = p
    resetAdapterModelCatalogCache()
    expect(getAdapterModelCatalog()).toEqual(BUILTIN_ADAPTER_MODEL_CATALOG)
    expect(defaultModelForAdapter('codex')).toBe('gpt-5.5')
  })

  it('re-resolves when the override file changes (no manual cache reset)', () => {
    const p = join(tmp, 'catalog.json')
    writeFileSync(p, JSON.stringify({ codex: { defaultModel: 'gpt-A' } }))
    process.env.CNK_CATALOG = p
    resetAdapterModelCatalogCache()
    expect(defaultModelForAdapter('codex')).toBe('gpt-A')

    // edit the file and bump its mtime; no resetAdapterModelCatalogCache() call
    writeFileSync(p, JSON.stringify({ codex: { defaultModel: 'gpt-B' } }))
    const future = new Date(Date.now() + 5000)
    utimesSync(p, future, future)
    expect(defaultModelForAdapter('codex')).toBe('gpt-B')
  })
})
