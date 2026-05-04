import type { AgentAdapter } from '../adapter'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode'
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex'
import { AntigravityAgentAdapter, type AntigravityAdapterOptions } from './antigravity'
import { GeminiAgentAdapter, type GeminiAdapterOptions } from './gemini'
import { ClaudeAgentAdapter, type ClaudeAdapterOptions } from './claude'

export type AdapterName = 'opencode' | 'codex' | 'antigravity' | 'gemini' | 'claude-code' // CI-allow-literal

/**
 * Adapter names that have an SDK adapter but NO entry in `AGENT_CATALOG`.
 *
 * `selectAgent` (catalog.ts) throws "Unknown agent type" for any name not in
 * the catalog, so dispatch must bypass `selectAgent` for these names and
 * construct the {name, model} pair directly. The adapter's `supportedModels()`
 * provides the default when `--model` is absent. There is no fallback agent
 * for SDK-only adapters — a failure short-circuits the retry loop.
 */
export const SDK_ONLY_ADAPTERS: readonly string[] = ['codex'] // CI-allow-literal

export type AdapterOptions =
  | ({ name: 'opencode' } & OpencodeAdapterOptions)
  | ({ name: 'codex' } & CodexAdapterOptions)
  | ({ name: 'antigravity' } & AntigravityAdapterOptions)
  | ({ name: 'gemini' } & GeminiAdapterOptions)
  | ({ name: 'claude-code' } & ClaudeAdapterOptions) // CI-allow-literal

export function getAdapter(name: string, options: Record<string, unknown>): AgentAdapter {
  switch (name) {
    case 'opencode':
      return new OpencodeAgentAdapter({
        port: Number(options.port ?? 4096),
        hostname: typeof options.hostname === 'string' ? options.hostname : undefined,
        password: typeof options.password === 'string' ? options.password : process.env.OPENCODE_SERVER_PASSWORD,
      })
    case 'codex':
      return new CodexAgentAdapter({
        apiKey: typeof options.apiKey === 'string' ? options.apiKey : (process.env.CODEX_API_KEY ?? process.env.OPENAI_API_KEY),
        baseUrl: typeof options.baseUrl === 'string' ? options.baseUrl : undefined,
        codexPathOverride: typeof options.codexPathOverride === 'string' ? options.codexPathOverride : undefined,
        sandboxMode: typeof options.sandboxMode === 'string' ? options.sandboxMode as CodexAdapterOptions['sandboxMode'] : 'workspace-write',
        approvalPolicy: typeof options.approvalPolicy === 'string' ? options.approvalPolicy as CodexAdapterOptions['approvalPolicy'] : 'never',
      })
    case 'antigravity':
      return new AntigravityAgentAdapter({})
    case 'gemini':
      return new GeminiAgentAdapter({
        targetDir: typeof options.targetDir === 'string' ? options.targetDir : undefined,
      })
    case 'claude-code': // CI-allow-literal
      return new ClaudeAgentAdapter({
        apiKey: typeof options.apiKey === 'string' ? options.apiKey : undefined,
      })
    default:
      throw new Error(`unknown adapter: ${name}`)
  }
}
