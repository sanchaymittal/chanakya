// src/agents/adapters/antigravity-types.d.ts
declare module '@sanchaymittal/antigravity-cli/src/agent' {
  export interface AgRunCtx {
    sidecarInfo?: unknown
    sidecarInfoTimestamp?: number
    SIDECAR_CACHE_TTL?: number
  }
  export interface AgRunMcpData {
    tools: Array<{ definition: { function: { name: string } } }>
    clients: Map<string, unknown>
  }
  export interface AgRunOpts {
    cwd?: string
    logger?: {
      log: (...args: unknown[]) => void
      error: (...args: unknown[]) => void
      write: (s: string) => void
    }
  }
  export function runAgent(
    ctx: AgRunCtx,
    intent: string,
    modelEnum: string,
    mcpData: AgRunMcpData,
    opts?: AgRunOpts
  ): Promise<{ done: boolean }>
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/discovery' {
  export function discoverSidecar(opts?: { force?: boolean }): Promise<{
    port: number
    csrfToken: string
    certPath: string | null
    timestamp: number
  }>
  export const SIDECAR_BINARY_NAMES: readonly string[]
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/usage' {
  export function snapshotUsage(): Promise<Record<string, unknown>>
  export function diffUsage(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown>
  export function persistRunUsage(diff: Record<string, unknown>): Promise<void>
  export function loadHistory(): Promise<Array<Record<string, unknown>>>
}

declare module '@sanchaymittal/antigravity-cli/src/mcp/client' {
  export function initMcpServers(opts: { cwd: string }): Promise<{
    tools: Array<{ definition: { function: { name: string } } }>
    clients: Map<string, unknown>
  }>
  export function shutdownMcpServers(clients: Map<string, unknown>): Promise<void>
}

declare module '@sanchaymittal/antigravity-cli/src/models' {
  export const MODEL_MAP: Record<string, { value: string; description?: string }>
  export const DEFAULT_MODEL_KEY: string
  export function resolveModel(id: string): { value: string; description?: string } | undefined
}
