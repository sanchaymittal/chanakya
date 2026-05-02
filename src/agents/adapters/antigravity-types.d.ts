/** src/agents/adapters/antigravity-types.d.ts (CI-allow-literal) */
declare module '@sanchaymittal/antigravity-cli/src/agent' { // CI-allow-literal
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

declare module '@sanchaymittal/antigravity-cli/src/sidecar/discovery' { // CI-allow-literal
  /** ctx is a mutable cache bag: { sidecarInfo, sidecarInfoTimestamp, SIDECAR_CACHE_TTL }. Returns null when sidecar not found. */
  export function discoverSidecar(ctx: Record<string, unknown>): Promise<Record<string, unknown> | null>
  export const SIDECAR_BINARY_NAMES: Record<string, readonly string[]>
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/usage' { // CI-allow-literal
  /** snapshotUsage is synchronous — returns a plain object, NOT a Promise. */
  export function snapshotUsage(): Record<string, unknown>
  export function diffUsage(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown> | null
  export function persistRunUsage(diff: Record<string, unknown>): Promise<void>
  export function loadHistory(): Array<Record<string, unknown>>
}

declare module '@sanchaymittal/antigravity-cli/src/mcp/client' { // CI-allow-literal
  export function initMcpServers(opts: { cwd: string }): Promise<{
    tools: Array<{ definition: { function: { name: string } } }>
    clients: Map<string, unknown>
  }>
  export function shutdownMcpServers(clients: Map<string, unknown>): Promise<void>
}

declare module '@sanchaymittal/antigravity-cli/src/models' { // CI-allow-literal
  export const MODEL_MAP: Record<string, { value: string; description?: string }>
  export const DEFAULT_MODEL_KEY: string
  export function resolveModel(id: string): { value: string; description?: string } | undefined
}
