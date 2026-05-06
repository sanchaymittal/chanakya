import type { AgentAdapter } from '../adapter.js'
import { ClaudeAgentAdapter } from './claude.js'
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex.js'
import { GeminiAgentAdapter } from './gemini.js'
import { MockAdapter, type MockAdapterOptions } from './mock.js'

export type AdapterName = 'claude-code' | 'codex' | 'gemini' | 'mock'

export const SUPPORTED_ADAPTERS: readonly AdapterName[] = [
  'claude-code',
  'codex',
  'gemini',
  'mock',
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
    case 'claude-code':
      return new ClaudeAgentAdapter()
    case 'codex':
      return new CodexAgentAdapter(options.codex)
    case 'gemini':
      return new GeminiAgentAdapter()
    case 'mock':
      return new MockAdapter(options.mock)
    default: {
      const _exhaustive: never = name
      throw new Error(`unknown adapter: ${String(_exhaustive)}`)
    }
  }
}
