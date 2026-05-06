/**
 * Minimal type shims for @sanchaymittal/antigravity-cli subpath imports.
 * The package ships prebuilt CommonJS .js files with no bundled .d.ts files.
 * Typed interfaces live in the adapter file; these declarations just satisfy
 * TypeScript's module-resolution requirement.
 */

declare module '@sanchaymittal/antigravity-cli/src/models' {
  export const MODEL_MAP: Record<
    string,
    {
      value: number
      name: string
      owned_by: string
      context: number
      output: number
      hidden?: boolean
    }
  >
  export const DEFAULT_MODEL_KEY: string
  export function resolveModel(
    model: string,
  ): { key: string; value: number; name: string; owned_by: string; context: number; output: number }
}

declare module '@sanchaymittal/antigravity-cli/src/agent' {
  export function runAgent(
    ctx: Record<string, unknown>,
    intent: string,
    modelEnum: number,
    mcpData: { tools: unknown[]; clients: Map<string, unknown> },
    opts: {
      cwd: string
      logger: {
        write: (s: string) => void
        log: (...a: unknown[]) => void
        error: (...a: unknown[]) => void
      }
    },
  ): Promise<{ done: boolean }>
}

declare module '@sanchaymittal/antigravity-cli/src/mcp/client' {
  export function initMcpServers(opts: {
    cwd: string
  }): Promise<{ tools: unknown[]; clients: Map<string, unknown> }>
  export function shutdownMcpServers(clients: Map<string, unknown>): Promise<void>
}

declare module '@sanchaymittal/antigravity-cli/src/sidecar/discovery' {
  export function discoverSidecar(ctx: Record<string, unknown>): Promise<unknown>
}
