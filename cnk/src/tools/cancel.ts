import {
  appendEvent,
  deregisterAborter,
  getAborter,
} from '../subagent-store.js'
import {
  _hasTerminalEmitted,
  _markTerminalEmitted,
  _unmarkTerminalEmittedForCancelRollback,
} from './dispatch.js'

export interface CancelInput {
  subagentId: string
  reason?: string
}

export interface CancelOutput {
  ok: boolean
  alreadyTerminal?: boolean
}

/**
 * Abort an in-flight subagent. Writes a terminal `error` event recording the
 * reason, then aborts the adapter. If no aborter is registered (subagent
 * already terminal or never existed), returns ok=false with alreadyTerminal=true.
 *
 * H7: uses the shared _terminalEmitted set from dispatch.ts to ensure exactly
 * one terminal event is written even when cancel() races with the adapter's own
 * abort-path terminal yield.
 */
export function cancel(input: CancelInput): CancelOutput {
  if (!input.subagentId) {
    throw new Error('subagentId is required')
  }
  const ac = getAborter(input.subagentId)
  if (!ac) {
    return { ok: false, alreadyTerminal: true }
  }
  const reason = input.reason ?? 'cancelled by caller'
  // H7: claim the terminal slot first so the dispatch pump won't race a
  // duplicate terminal in. If appendEvent throws (ENOSPC/EPERM) we MUST
  // roll the slot back so the pump can still write its own terminal —
  // otherwise the JSONL ends with no terminal and tail polls forever
  // (fix-list r24-r27 cancel.ts:37/38, seen 7×).
  if (!_hasTerminalEmitted(input.subagentId)) {
    _markTerminalEmitted(input.subagentId)
    try {
      appendEvent(input.subagentId, {
        type: 'error',
        kind: 'unknown',
        message: `cancelled: ${reason}`,
        retryable: false,
      })
    } catch (err) {
      _unmarkTerminalEmittedForCancelRollback(input.subagentId)
      throw err
    }
  }
  // Deregister BEFORE abort so synchronous abort listeners that re-enter
  // getAborter see a clean state (fix-list cancel.ts:47).
  deregisterAborter(input.subagentId)
  ac.abort()
  return { ok: true }
}
