import type { AgentAdapter } from '../adapter.js'
import { AntigravityAgentAdapter } from './antigravity.js'
import { ClaudeAgentAdapter } from './claude.js'
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex.js'
import { GeminiAgentAdapter } from './gemini.js'
import { MockAdapter, type MockAdapterOptions } from './mock.js'
import { OpencodeAgentAdapter } from './opencode.js'

export type AdapterName = 'antigravity' | 'claude-code' | 'codex' | 'gemini' | 'mock' | 'opencode'

export const SUPPORTED_ADAPTERS: readonly AdapterName[] = [
  'antigravity',
  'claude-code',
  'codex',
  'gemini',
  'mock',
  'opencode',
]

export interface GetAdapterOptions {
  codex?: CodexAdapterOptions
  mock?: MockAdapterOptions
}

export function getAdapter(
  name: AdapterName,
  options: GetAdapterOptions = {},
): AgentAdapter {
  switch (name) {
    case 'antigravity':
      return new AntigravityAgentAdapter()
    case 'claude-code':
      return new ClaudeAgentAdapter()
    case 'codex':
      return new CodexAgentAdapter(options.codex)
    case 'gemini':
      return new GeminiAgentAdapter()
    case 'mock':
      return new MockAdapter(options.mock)
    case 'opencode':
      return new OpencodeAgentAdapter()
    default: {
      const _exhaustive: never = name
      throw new Error(`unknown adapter: ${String(_exhaustive)}`)
    }
  }
}
