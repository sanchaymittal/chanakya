import {
  ADAPTER_MODEL_CATALOG,
  ADAPTER_NAMES as CNK_ADAPTER_NAMES,
  EFFORT_ORDER,
  PREFERRED_SUBAGENT_ADAPTERS,
  defaultModelForAdapter as cnkDefaultModelForAdapter,
  isAdapterName,
  isModelForAdapter,
  listModelsForAdapter,
  resolveDispatchModel,
  resolveModelForEffort,
  supportsNativeChildRoute,
} from '@sanchaymittal/cnk/dist/adapters/catalog.js'
import type { AdapterName } from '@sanchaymittal/cnk/dist/adapters/index.js'

export type { AdapterModelCatalogEntry, AdapterModelProfile, ModelEffort } from '@sanchaymittal/cnk/dist/adapters/catalog.js'
export type { AdapterName } from '@sanchaymittal/cnk/dist/adapters/index.js'

export const ADAPTER_NAMES = CNK_ADAPTER_NAMES
export const ADAPTERS = ADAPTER_NAMES

export { ADAPTER_MODEL_CATALOG, EFFORT_ORDER, PREFERRED_SUBAGENT_ADAPTERS, isAdapterName, isModelForAdapter, listModelsForAdapter, resolveDispatchModel, resolveModelForEffort, supportsNativeChildRoute }

export function defaultModelForAdapter(adapter: AdapterName): string | null {
  return cnkDefaultModelForAdapter(adapter) ?? null
}
