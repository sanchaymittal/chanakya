import type { AgentAdapter } from '../adapter.js'
import { AiderAgentAdapter } from './aider.js'
import { AmpAgentAdapter } from './amp.js'
import { AntigravityAgentAdapter } from './antigravity.js'
import { AuggieAgentAdapter } from './auggie.js'
import { ClaudeAgentAdapter, type ClaudeAdapterOptions } from './claude.js'
import { CodexAgentAdapter, type CodexAdapterOptions } from './codex.js'
import { CursorAgentAdapter } from './cursor.js'
import { GeminiAgentAdapter } from './gemini.js'
import { GooseAgentAdapter } from './goose.js'
import { MockAdapter, type MockAdapterOptions } from './mock.js'
import { MimoAgentAdapter, type MimoAdapterOptions } from './mimo.js'
import { OpencodeAgentAdapter, type OpencodeAdapterOptions } from './opencode.js'
import { OpenHandsAgentAdapter } from './openhands.js'
import { QwenAgentAdapter } from './qwen.js'
export { ADAPTER_STREAM_CONTRACTS, streamContractFor } from './stream-contracts.js'

export type AdapterName = 'aider' | 'amp' | 'antigravity' | 'auggie' | 'claude-code' | 'codex' | 'cursor' | 'gemini' | 'goose' | 'mimo' | 'mock' | 'opencode' | 'openhands' | 'qwen'

export const SUPPORTED_ADAPTERS: readonly AdapterName[] = [
  'aider',
  'amp',
  'antigravity',
  'auggie',
  'claude-code',
  'codex',
  'cursor',
  'gemini',
  'goose',
  'mimo',
  'mock',
  'opencode',
  'openhands',
  'qwen',
]

export interface GetAdapterOptions {
  codex?: CodexAdapterOptions
  mock?: MockAdapterOptions
  /**
   * Permission mode forwarded to claude-code and opencode adapters.
   * Codex ignores this field (use sandboxMode instead).
   * Default per adapter: 'bypassPermissions' (no regression when unset).
   */
  permissionMode?: ClaudeAdapterOptions['permissionMode']
  /**
   * Sandbox mode forwarded to the codex adapter.
   * Claude-code and opencode ignore this field (use permissionMode instead).
   * Default: 'workspace-write' (no regression when unset).
   */
  sandboxMode?: CodexAdapterOptions['sandboxMode']
}

export function getAdapter(
  name: AdapterName,
  options: GetAdapterOptions = {},
): AgentAdapter {
  switch (name) {
    case 'aider':
      return new AiderAgentAdapter()
    case 'amp':
      return new AmpAgentAdapter()
    case 'antigravity':
      return new AntigravityAgentAdapter()
    case 'auggie':
      return new AuggieAgentAdapter()
    case 'claude-code':
      return new ClaudeAgentAdapter(
        options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {},
      )
    case 'codex':
      return new CodexAgentAdapter({
        ...options.codex,
        // Top-level sandboxMode wins over nested codex.sandboxMode when both set.
        ...(options.sandboxMode !== undefined ? { sandboxMode: options.sandboxMode } : {}),
      })
    case 'cursor':
      return new CursorAgentAdapter()
    case 'gemini':
      return new GeminiAgentAdapter()
    case 'goose':
      return new GooseAgentAdapter()
    case 'mimo':
      return new MimoAgentAdapter(
        options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {},
      )
    case 'mock':
      return new MockAdapter(options.mock)
    case 'opencode':
      return new OpencodeAgentAdapter(
        options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {},
      )
    case 'openhands':
      return new OpenHandsAgentAdapter()
    case 'qwen':
      return new QwenAgentAdapter()
    default: {
      const _exhaustive: never = name
      throw new Error(`unknown adapter: ${String(_exhaustive)}`)
    }
  }
}
