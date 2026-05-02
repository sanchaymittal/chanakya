import type { AgentAdapter } from '../adapter'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode'
import { AntigravityAgentAdapter, type AntigravityAdapterOptions } from './antigravity'

export type AdapterName = 'opencode' | 'antigravity'

export type AdapterOptions =
  | ({ name: 'opencode' } & OpencodeAdapterOptions)
  | ({ name: 'antigravity' } & AntigravityAdapterOptions)

export function getAdapter(name: string, options: Record<string, unknown>): AgentAdapter {
  switch (name) {
    case 'opencode':
      return new OpencodeAgentAdapter({
        port: Number(options.port ?? 4096),
        hostname: typeof options.hostname === 'string' ? options.hostname : undefined,
        password: typeof options.password === 'string' ? options.password : process.env.OPENCODE_SERVER_PASSWORD,
      })
    case 'antigravity':
      return new AntigravityAgentAdapter({
        maxTurns: typeof options.maxTurns === 'number' ? options.maxTurns : undefined,
      })
    default:
      throw new Error(`unknown adapter: ${name}`)
  }
}
