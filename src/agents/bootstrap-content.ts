export const WORKER_BOOTSTRAP_RULES = [
  'See CLAUDE.md.',
  '',
  'Fan-out hint: call register_task({ spec: { name, intent }, dependsOn? }) to spawn sub-tasks; the coordinator fan-out picks them up when deps complete.',
  '',
  '@./skills/session-handover/SKILL.md',
].join('\n')

export const ORCHESTRATOR_BOOTSTRAP_RULES = [
  'See CLAUDE.md.',
  '',
  '@./skills/session-handover/SKILL.md',
  '@./skills/spawn-agent.md',
  '@./skills/chanakya/SKILL.md',
].join('\n')

// Backwards-compatible alias: workers by default
export const AGENT_BOOTSTRAP_RULES = WORKER_BOOTSTRAP_RULES