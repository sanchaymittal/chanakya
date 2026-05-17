import {
  SUPPORTED_ADAPTERS,
  listModelsForAdapter,
  type AdapterName,
} from '@sanchaymittal/cnk-adapters'

export * from '@sanchaymittal/cnk-adapters'

export const ADAPTER_NAMES: readonly AdapterName[] = SUPPORTED_ADAPTERS
export const ADAPTERS: readonly AdapterName[] = SUPPORTED_ADAPTERS

export function isAdapterName(name: string): name is AdapterName {
  return (SUPPORTED_ADAPTERS as readonly string[]).includes(name)
}

export function isModelForAdapter(adapter: AdapterName, model: string): boolean {
  return listModelsForAdapter(adapter).some((entry) => entry.id === model)
}
