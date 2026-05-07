import { v4 as uuidv4 } from 'uuid'
import {
  getAdapter,
  type AdapterName,
  type GetAdapterOptions,
  SUPPORTED_ADAPTERS,
} from '../adapters/index.js'
import {
  appendEvent,
  deregisterAborter,
  registerAborter,
  type StoredEvent,
} from '../subagent-store.js'

export interface DispatchInput {
  intent: string
  agent: AdapterName
  model?: string
  cwd?: string
  /**
   * Permission mode forwarded to claude-code and opencode adapters.
   * Default: 'bypassPermissions' (current hardcoded posture — no regression).
   */
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  /**
   * Sandbox mode forwarded to the codex adapter.
   * Default: 'workspace-write' (current hardcoded posture — no regression).
   */
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Test-only — forwarded to adapter factory for the mock backend. */
  _adapterOptions?: GetAdapterOptions
}

export interface DispatchOutput {
  subagentId: string
}

/**
 * Module-level set of subagent IDs for which a terminal event has already been
 * written. Prevents double-terminal when cancel() races with the adapter's own
 * abort-path terminal event. Single-threaded JS: Set.has + Set.add is atomic.
 */
const _terminalEmitted = new Set<string>()

/** Used by cancel.ts to check before writing its synthetic terminal. */
export function _hasTerminalEmitted(subagentId: string): boolean {
  return _terminalEmitted.has(subagentId)
}

/** Used by cancel.ts to claim the terminal slot before writing. */
export function _markTerminalEmitted(subagentId: string): void {
  _terminalEmitted.add(subagentId)
}

/**
 * Used by cancel.ts ONLY when its appendEvent throws — rolls back the slot
 * claim so the dispatch pump can write its own terminal. Do not call from
 * non-rollback paths or H7 single-terminal invariant breaks.
 */
export function _unmarkTerminalEmittedForCancelRollback(
  subagentId: string,
): void {
  _terminalEmitted.delete(subagentId)
}

/** Test-only: reset terminal-emitted state between tests. */
export function _resetTerminalEmittedForTests(): void {
  _terminalEmitted.clear()
}

/**
 * Spawn a subagent. Returns immediately with an id. The adapter runs in a
 * detached promise; events stream into the JSONL store. Caller polls via
 * tail until terminalReached.
 */
export function dispatch(
  input: DispatchInput,
  onProgress?: (stored: StoredEvent) => void,
): DispatchOutput {
  if (!input.intent) {
    throw new Error('intent is required')
  }
  if (!SUPPORTED_ADAPTERS.includes(input.agent)) {
    throw new Error(
      `unsupported agent: ${input.agent}. Supported: ${SUPPORTED_ADAPTERS.join(', ')}`,
    )
  }

  const subagentId = uuidv4()
  // Top-level permissionMode/sandboxMode win over _adapterOptions fields.
  const adapterOpts: GetAdapterOptions = {
    ...(input._adapterOptions ?? {}),
    ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
    ...(input.sandboxMode !== undefined ? { sandboxMode: input.sandboxMode } : {}),
  }
  const adapter = getAdapter(input.agent, adapterOpts)
  const ac = new AbortController()

  // H3: wrap registerAborter + first appendEvent together so a failure in
  // appendEvent (ENOSPC, EPERM, mkdirSync failure) doesn't leave a stale
  // aborter in the map. Deregister on any throw, then re-throw.
  try {
    registerAborter(subagentId, ac)
    appendEvent(subagentId, {
      type: 'subagent_started',
      agent: input.agent,
      model: input.model,
      cwd: input.cwd ?? process.cwd(),
    })
  } catch (err) {
    deregisterAborter(subagentId)
    throw err
  }

  // Detached pump. Errors are surfaced as terminal `error` events in the JSONL.
  void (async () => {
    try {
      for await (const evt of adapter.start({
        intent: input.intent,
        model: input.model,
        cwd: input.cwd ?? process.cwd(),
        signal: ac.signal,
      })) {
        if (evt.type === 'done' || evt.type === 'error' || evt.type === 'agent_init_failed') {
          // H7: exactly one terminal per subagent — cancel() may have already written one.
          if (!_terminalEmitted.has(subagentId)) {
            _terminalEmitted.add(subagentId)
            const stored = appendEvent(subagentId, evt)
            if (onProgress) {
              try {
                onProgress(stored)
              } catch {
                // never throw out of the pump
              }
            }
          }
          break
        }
        const stored = appendEvent(subagentId, evt)
        if (onProgress) {
          try {
            onProgress(stored)
          } catch {
            // never throw out of the pump
          }
        }
      }
    } catch (err: unknown) {
      try {
        // H7: skip if cancel() already wrote the terminal event.
        if (!_terminalEmitted.has(subagentId)) {
          _terminalEmitted.add(subagentId)
          appendEvent(subagentId, {
            type: 'error',
            kind: 'unknown',
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          })
        }
      } catch (appendErr: unknown) {
        console.error(
          'dispatch detached pump failed to append terminal error event',
          err,
          appendErr,
        )
      }
    } finally {
      deregisterAborter(subagentId)
    }
  })()

  return { subagentId }
}
