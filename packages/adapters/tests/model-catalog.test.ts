import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  defaultModelForAdapter,
  formatAdapterModelCatalogMarkdown,
  listAdapterModelCatalog,
  listModelsForAdapter,
  PREFERRED_SUBAGENT_ADAPTERS,
  resolveDispatchModel,
  resolveModelForEffort,
} from '../src/adapters/catalog.js'
import {
  getAdapter,
  SUPPORTED_ADAPTERS,
  type AdapterName,
} from '../src/adapters/index.js'

describe('adapter model catalog', () => {
  it('prefers antigravity and codex for subagent routing', () => {
    expect(PREFERRED_SUBAGENT_ADAPTERS).toEqual(['antigravity', 'codex'])
  })

  it('keeps gemini effort mapping explicit', () => {
    expect(defaultModelForAdapter('gemini')).toBe('gemini-2.5-flash')
    expect(resolveModelForEffort('gemini', 'low')).toBe('gemini-2.5-flash')
    expect(resolveModelForEffort('gemini', 'medium')).toBe('gemini-2.5-flash')
    expect(resolveModelForEffort('gemini', 'high')).toBe('gemini-2.5-pro')
    expect(resolveModelForEffort('gemini', 'xhigh')).toBe('gemini-2.5-pro')
    expect(resolveModelForEffort('gemini', 'max')).toBe('gemini-2.5-pro')
  })

  it('keeps antigravity auto-routing on the official agy default model', () => {
    expect(defaultModelForAdapter('antigravity')).toBe('auto')
    expect(resolveModelForEffort('antigravity', 'low')).toBe('auto')
    expect(resolveModelForEffort('antigravity', 'medium')).toBe('auto')
    expect(resolveModelForEffort('antigravity', 'high')).toBe('auto')
    expect(resolveModelForEffort('antigravity', 'xhigh')).toBe('auto')
    expect(resolveModelForEffort('antigravity', 'max')).toBe('auto')
  })

  it('routes codex to the locally available gpt-5.5 model', () => {
    expect(defaultModelForAdapter('codex')).toBe('gpt-5.5')
    expect(resolveModelForEffort('codex', 'max')).toBe('gpt-5.5')
  })

  it('routes opencode auto-selection to a free model that is available locally', () => {
    expect(defaultModelForAdapter('opencode')).toBe('opencode/nemotron-3-ultra-free')
    expect(resolveModelForEffort('opencode', 'low')).toBe('opencode/nemotron-3-ultra-free')
    expect(resolveModelForEffort('opencode', 'medium')).toBe('opencode/nemotron-3-ultra-free')
    expect(resolveModelForEffort('opencode', 'max')).toBe('opencode/nemotron-3-ultra-free')
  })

  it('keeps the opencode default provider-prefixed, supported, and off the retired model', () => {
    const defaultModel = defaultModelForAdapter('opencode')
    expect(defaultModel).toMatch(/^opencode\//)
    expect(listModelsForAdapter('opencode').map((m) => m.id)).toContain(defaultModel)
    expect(defaultModel).not.toBe('opencode/nemotron-3-super-free')
    expect(getAdapter('opencode').supportedModels()).toContain(defaultModel)
    expect(getAdapter('opencode').supportedModels()).not.toContain('opencode/nemotron-3-super-free')
  })

  it('manual model override always wins over effort routing', () => {
    expect(resolveDispatchModel({
      agent: 'antigravity',
      effort: 'low',
      model: 'claude-opus-4-6-thinking',
    })).toBe('claude-opus-4-6-thinking')
  })

  it('returns undefined for adapters without a default catalog model', () => {
    expect(defaultModelForAdapter('mock')).toBeUndefined()
    expect(listModelsForAdapter('mock')).toEqual([])
    expect(resolveDispatchModel({ agent: 'mock' })).toBeUndefined()
  })

  it('exposes a docs-ready catalog for every supported coding agent', () => {
    const rows = listAdapterModelCatalog()

    expect(rows.map((row) => row.agent)).toEqual(SUPPORTED_ADAPTERS)

    const codex = rows.find((row) => row.agent === 'codex')
    expect(codex).toMatchObject({
      agent: 'codex',
      defaultModel: 'gpt-5.5',
      efforts: {
        low: 'gpt-4o',
        medium: 'gpt-4.1',
        high: 'gpt-5',
        xhigh: 'gpt-5.4',
        max: 'gpt-5.5',
      },
      models: ['gpt-4o', 'gpt-4.1', 'gpt-5', 'gpt-5.4', 'gpt-5.5', 'o3'],
      manualOnlyModels: ['o3'],
    })
  })

  it('renders the canonical model catalog as markdown', () => {
    const markdown = formatAdapterModelCatalogMarkdown()

    expect(markdown).toContain('| Adapter | Default | `low` | `medium` | `high` | `xhigh` | `max` | Manual-only models |')
    expect(markdown).toContain('| `codex` | `gpt-5.5` | `gpt-4o` | `gpt-4.1` | `gpt-5` | `gpt-5.4` | `gpt-5.5` | `o3` |')
    expect(markdown).toContain('| `mock` | - | - | - | - | - | - | - |')
  })



  it('keeps catalog defaults and auto-select models aligned with adapter supportedModels', () => {
    for (const agent of SUPPORTED_ADAPTERS) {
      const supported = new Set(getAdapter(agent as AdapterName).supportedModels())
      const defaultModel = defaultModelForAdapter(agent)
      if (defaultModel) {
        expect(supported.has(defaultModel), `${agent} default model ${defaultModel}`).toBe(true)
      }

      for (const model of listModelsForAdapter(agent)) {
        if (model.autoSelect === false) continue
        expect(supported.has(model.id), `${agent} auto-select model ${model.id}`).toBe(true)
      }
    }
  })

  it('catalogs every supported model exposed by coding-agent adapters', () => {
    for (const agent of SUPPORTED_ADAPTERS) {
      if (agent === 'mock') continue
      const supported = getAdapter(agent as AdapterName).supportedModels()
      const cataloged = new Set(listModelsForAdapter(agent).map((model) => model.id))

      for (const model of supported) {
        expect(cataloged.has(model), `${agent} supported model ${model}`).toBe(true)
      }
    }
  })

  it('is in sync with docs/model-catalog.md', () => {
    const markdown = formatAdapterModelCatalogMarkdown()
    const filePath = new URL('../../../docs/model-catalog.md', import.meta.url)
    const fileContent = readFileSync(filePath, 'utf8')
    expect(fileContent).toBe(markdown)
  })
})
