export const ADAPTERS = ['gemini', 'antigravity', 'codex', 'opencode', 'claude-code', 'mock'] as const
export const ADAPTER_NAMES = ADAPTERS
export type AdapterName = typeof ADAPTERS[number]
export type ModelEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface AdapterModelProfile {
  id: string
  effort: ModelEffort
  autoSelect?: boolean
}

export interface AdapterModelCatalogEntry {
  defaultModel?: string
  models: readonly AdapterModelProfile[]
}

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

export function isAdapterName(s: string): s is AdapterName {
  return (ADAPTERS as readonly string[]).includes(s)
}

export function listModelsForAdapter(adapter: AdapterName): readonly AdapterModelProfile[] {
  return ADAPTER_MODEL_CATALOG[adapter].models
}

export function defaultModelForAdapter(adapter: AdapterName): string | null {
  return ADAPTER_MODEL_CATALOG[adapter].defaultModel ?? ADAPTER_MODEL_CATALOG[adapter].models[0]?.id ?? null
}

export function isModelForAdapter(adapter: AdapterName, model: string): boolean {
  return listModelsForAdapter(adapter).some((entry) => entry.id === model)
}
