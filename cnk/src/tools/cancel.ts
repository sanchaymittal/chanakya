import {
  appendEvent,
  deregisterAborter,
  getAborter,
} from '../subagent-store.js'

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
  appendEvent(input.subagentId, {
    type: 'error',
    kind: 'unknown',
    message: `cancelled: ${reason}`,
    retryable: false,
  })
  ac.abort()
  deregisterAborter(input.subagentId)
  return { ok: true }
}
