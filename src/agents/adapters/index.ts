import type { AgentAdapter } from '../adapter'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode'

export type AdapterName = 'opencode'

export type AdapterOptions =
  | ({ name: 'opencode' } & OpencodeAdapterOptions)

export function getAdapter(name: string, options: Record<string, unknown>): AgentAdapter {
  switch (name) {
    case 'opencode':
      return new OpencodeAgentAdapter({
        port: Number(options.port ?? 4096),
        hostname: typeof options.hostname === 'string' ? options.hostname : undefined,
        password: typeof options.password === 'string' ? options.password : process.env.OPENCODE_SERVER_PASSWORD,
      })
    default:
      throw new Error(`unknown adapter: ${name}`)
  }
}
