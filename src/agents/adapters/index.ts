import type { AgentAdapter } from '../adapter'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode'
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex'

export type AdapterName = 'opencode' | 'codex'

export type AdapterOptions =
  | ({ name: 'opencode' } & OpencodeAdapterOptions)
  | ({ name: 'codex' } & CodexAdapterOptions)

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
    default:
      throw new Error(`unknown adapter: ${name}`)
  }
}
