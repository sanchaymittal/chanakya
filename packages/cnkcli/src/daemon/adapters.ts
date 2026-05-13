export const ADAPTERS = ['claude-code', 'codex', 'gemini', 'opencode', 'antigravity'] as const
export const ADAPTER_NAMES = ADAPTERS
export type AdapterName = typeof ADAPTERS[number]

export function isAdapterName(s: string): s is AdapterName {
  return (ADAPTERS as readonly string[]).includes(s)
}
