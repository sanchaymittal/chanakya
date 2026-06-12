import {
  appendEvent,
  deregisterAborter,
  getAborter,
} from '@sanchaymittal/cnk-storage'
import {
  _hasTerminalEmitted,
  _markTerminalEmitted,
  _unmarkTerminalEmittedForCancelRollback,
} from './dispatch.js'
import { getPidStore } from '@sanchaymittal/cnk-event'

export interface CancelInput {
  subagentId: string
  reason?: string
}

/** C1 — when subagent runs out-of-process (daemon path), look it up in
 * pid_store and SIGTERM the child. Child's SIGTERM handler aborts the
 * AbortController; the pump writes its own terminal event. Returns true
 * if a SIGTERM was sent to a live pid (caller should NOT also write a
 * synthetic terminal — child will). */
function tryCancelOutOfProcess(subagentId: string): boolean {
  try {
    const pidStore = getPidStore()
    const rec = pidStore.get(subagentId)
    if (!rec) return false
    const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
    if (!isAlive(rec.pid)) return false
    try { process.kill(rec.pid, 'SIGTERM') } catch { /* race: pid died between liveness check + kill */ }
    // Remove stale row regardless of kill success to prevent PID reuse attacks (T2-4).
    void pidStore.remove(subagentId).catch(() => {})
    return true
  } catch {
    return false
  }
}

export interface CancelOutput {
  ok: boolean
  alreadyTerminal?: boolean
  /**
   * Discriminates the two no-aborter cases when ok=false and alreadyTerminal=true:
   *   'terminal' — subagent ran and finished; aborter was deregistered by the
   *                dispatch finally block after a terminal event was emitted.
   *   'unknown'  — subagentId was never registered, or _hasTerminalEmitted was
   *                evicted from the bounded FIFO set (false-negative window).
   *
   * Intentionally kept as an optional field so existing callers that only check
   * ok/alreadyTerminal are not broken.
   */
  cause?: 'terminal' | 'unknown'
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
  // C1 — out-of-process path: child receives SIGTERM, aborts itself, writes
  // its own terminal event. No daemon-side terminal write needed.
  if (tryCancelOutOfProcess(input.subagentId)) {
    return { ok: true }
  }
  const ac = getAborter(input.subagentId)
  if (!ac) {
    // Distinguish "already finished" from "never existed / state evicted".
    // _hasTerminalEmitted uses a bounded FIFO set; evicted entries fall back to
    // 'unknown' (acceptable false-negative window, documented on CancelOutput).
    const cause = _hasTerminalEmitted(input.subagentId) ? 'terminal' : 'unknown'
    return { ok: false, alreadyTerminal: true, cause }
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
