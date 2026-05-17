import type { AgentEvent } from './types.js'

/**
 * Minimal port of codex-rs/tui/src/streaming/controller.rs classification.
 * Decides whether an event should be committed to native scrollback
 * (finalized output, joins shell history) or stay in the inline LiveTail
 * (transient in-flight signal).
 *
 * Unknown event types default to 'tail' (forward-compat — new event types
 * appear in the daemon as tail-only until classifier is updated).
 */
export type Classification = 'commit' | 'tail'

const COMMIT_TYPES = new Set<string>([
  'subagent_started',
  'tool_call',
  'tool_result',
  'message',
  'done',
  'error',
  'agent_init_ok',
  'agent_init_failed',
])

export function classifyEvent(e: AgentEvent): Classification {
  return COMMIT_TYPES.has((e as { type: string }).type) ? 'commit' : 'tail'
}
