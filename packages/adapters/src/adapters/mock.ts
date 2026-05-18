/**
 * Synthetic adapter for protocol smoke tests. No SDK calls, no API keys.
 * Yields a fixed AgentEvent sequence with optional inter-event delay so
 * cancel-mid-stream tests can interrupt before terminal.
 */

import type {
  AgentAdapter,
  AgentAdapterStartArgs,
  AgentEvent,
} from '../adapter.js'

export interface MockAdapterOptions {
  events?: AgentEvent[]
  delayMs?: number
  onStart?: (args: AgentAdapterStartArgs) => void
  /**
   * Test-only: if true, the mock keeps yielding events after abort instead
   * of short-circuiting to a cancelled-error. Used to reproduce the
   * post-cancel-event-leak bug (fix-list dispatch.ts:128).
   */
  ignoreAbort?: boolean
}

const DEFAULT_SEQUENCE: AgentEvent[] = [
  { type: 'agent_init_started' },
  { type: 'agent_init_ok' },
  { type: 'message', text: 'mock response' },
  { type: 'tool_call', name: 'mock_tool', args: {}, callId: 'mock-1' },
  { type: 'tool_result', callId: 'mock-1', result: 'ok' },
  { type: 'usage', inputTokens: 100, outputTokens: 50, cachedTokens: 0 },
  { type: 'done', summary: 'mock done' },
]

export class MockAdapter implements AgentAdapter {
  readonly name = 'mock' as const

  private _abort: AbortController | null = null

  constructor(private _options: MockAdapterOptions = {}) {}

  supportedModels(): readonly string[] {
    return ['mock-model']
  }

  async *start(args: AgentAdapterStartArgs): AsyncIterable<AgentEvent> {
    this._options.onStart?.(args)
    this._abort = new AbortController()
    const ac = this._abort
    args.signal?.addEventListener('abort', () => ac.abort(), { once: true })

    const sequence = this._options.events ?? DEFAULT_SEQUENCE
    const delayMs = this._options.delayMs ?? 0

    const ignoreAbort = this._options.ignoreAbort === true
    for (const evt of sequence) {
      if (!ignoreAbort && ac.signal.aborted) {
        yield {
          type: 'error',
          kind: 'unknown',
          message: 'cancelled',
          retryable: false,
        }
        return
      }
      if (delayMs > 0) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, delayMs)
          if (!ignoreAbort) {
            ac.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(t)
                resolve()
              },
              { once: true },
            )
          }
        })
      }
      yield evt
      if (evt.type === 'done' || evt.type === 'error') return
    }
  }

  async cancel(): Promise<void> {
    this._abort?.abort()
  }
}
