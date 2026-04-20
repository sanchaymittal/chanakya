export type BlockerCode =
  | 'config-missing'
  | 'api-key-missing'
  | 'no-agents-available'
  | 'all-quota-exhausted'
  | 'expert-and-deterministic-both-fail'
  | 'no-scoring-signal'
  | 'unknown-intent'

const MESSAGES: Record<BlockerCode, (ctx: any) => string> = {
  'config-missing': () => "blocker: ~/.chanakya/config.json missing; run 'chanakya config init'",
  'api-key-missing': () => "blocker: bench provider API key missing; set $CHANAKYA_LLM_STATS_KEY or config.benchProvider.apiKey",
  'no-agents-available': (c) => `blocker: no coding-agent CLI available (checked ${c.configured ?? '?'}); install one or add ~/.chanakya/agents.d/<your>.json`,
  'all-quota-exhausted': (c) => `blocker: all agents quota-exhausted; next reset ${c.nextReset ?? 'unknown'}`,
  'expert-and-deterministic-both-fail': () => 'blocker: expert unreachable AND no candidate survived hard filters',
  'no-scoring-signal': () => "blocker: no scoring signal — run 'chanakya bench fetch' or set ~/.chanakya/aliases.json",
  'unknown-intent': (c) => `blocker: intent '${c.intent}' not configured; known: ${(c.known ?? []).join(', ')}`,
}

export class BlockerError extends Error {
  constructor(public readonly code: BlockerCode, public readonly ctx: Record<string, unknown>) {
    super(MESSAGES[code](ctx))
    this.name = 'BlockerError'
  }
}
