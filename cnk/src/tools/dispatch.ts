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
 *
 * fix-list dispatch.ts:43 (HIGH, seen 5×): cap the set size so a long-lived
 * MCP server doesn't accumulate one entry per ever-dispatched subagent
 * forever. Subagent UUIDs are not reused, so FIFO eviction is safe — once
 * a terminal is in the JSONL, the cancel race window is closed for that id.
 */
const _terminalEmitted = new Set<string>()
const _TERMINAL_EMITTED_CAP = 10_000

/** Used by cancel.ts to check before writing its synthetic terminal. */
export function _hasTerminalEmitted(subagentId: string): boolean {
  return _terminalEmitted.has(subagentId)
}

/** Used by cancel.ts to claim the terminal slot before writing. */
export function _markTerminalEmitted(subagentId: string): void {
  _terminalEmitted.add(subagentId)
  if (_terminalEmitted.size > _TERMINAL_EMITTED_CAP) {
    // race-28 L59-66: snapshot keys BEFORE delete loop — iterator position
    // after delete() is implementation-defined and may skip entries.
    const toEvict = Array.from(_terminalEmitted).slice(
      0,
      _terminalEmitted.size - _TERMINAL_EMITTED_CAP,
    )
    for (const id of toEvict) {
      _terminalEmitted.delete(id)
    }
  }
}

/** Test-only: current size of the terminal-emitted set. */
export function _terminalEmittedSizeForTests(): number {
  return _terminalEmitted.size
}

/** Test-only: cap exposed for assertions. */
export const _TERMINAL_EMITTED_CAP_FOR_TESTS = _TERMINAL_EMITTED_CAP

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
        // fix-list dispatch.ts:128 (CRIT) + :113 (HIGH, seen 3×): once a
        // terminal has been written (by cancel.ts or an earlier iteration),
        // the adapter may still yield in-flight events — DO NOT append
        // anything more or the JSONL will have non-terminal events past the
        // terminal, breaking the "terminal is last" invariant.
        if (_terminalEmitted.has(subagentId)) break
        if (evt.type === 'done' || evt.type === 'error' || evt.type === 'agent_init_failed') {
          // H7: exactly one terminal per subagent — cancel() may have already written one.
          // race-28 L154-155: mark AFTER appendEvent succeeds; rollback on throw so
          // tail is not stranded (mark=true but no terminal in JSONL).
          _markTerminalEmitted(subagentId)
          let stored: ReturnType<typeof appendEvent>
          try {
            stored = appendEvent(subagentId, evt)
          } catch (appendErr: unknown) {
            // Rollback: terminal never reached JSONL — allow pump error-path to retry.
            _unmarkTerminalEmittedForCancelRollback(subagentId)
            throw appendErr
          }
          if (onProgress) {
            try {
              onProgress(stored)
            } catch {
              // never throw out of the pump
            }
          }
          break
        }
        let stored: ReturnType<typeof appendEvent>
        try {
          stored = appendEvent(subagentId, evt)
        } catch (appendErr: unknown) {
          // race-28 L165: log dropped non-terminal event so operator can diagnose.
          console.error(
            'dispatch pump: non-terminal appendEvent failed, event dropped',
            { subagentId, eventType: evt.type },
            appendErr,
          )
          // Continue pumping — do not kill the pump for a non-terminal drop.
          continue
        }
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
          _markTerminalEmitted(subagentId)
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
