import { describe, it, expect } from 'vitest'
import { WORKER_BOOTSTRAP_RULES, ORCHESTRATOR_BOOTSTRAP_RULES, AGENT_BOOTSTRAP_RULES } from '../../src/agents/bootstrap-content'

describe('bootstrap-content', () => {
  describe('WORKER_BOOTSTRAP_RULES', () => {
    it('excludes spawn-agent.md (worker cannot dispatch sub-agents)', () => {
      expect(WORKER_BOOTSTRAP_RULES).not.toContain('@./skills/spawn-agent.md')
    })

    it('excludes chanakya-harness (orchestrator-only skill)', () => {
      expect(WORKER_BOOTSTRAP_RULES).not.toContain('@./skills/chanakya-harness/SKILL.md')
    })

    it('includes session-handover (worker-scoped skill)', () => {
      expect(WORKER_BOOTSTRAP_RULES).toContain('@./skills/session-handover/SKILL.md')
    })
  })

  describe('ORCHESTRATOR_BOOTSTRAP_RULES', () => {
    it('includes spawn-agent.md (orchestrator can dispatch)', () => {
      expect(ORCHESTRATOR_BOOTSTRAP_RULES).toContain('@./skills/spawn-agent.md')
    })

    it('includes chanakya-harness (orchestrator skill)', () => {
      expect(ORCHESTRATOR_BOOTSTRAP_RULES).toContain('@./skills/chanakya-harness/SKILL.md')
    })

    it('includes session-handover', () => {
      expect(ORCHESTRATOR_BOOTSTRAP_RULES).toContain('@./skills/session-handover/SKILL.md')
    })
  })

  describe('AGENT_BOOTSTRAP_RULES', () => {
    it('is an alias for WORKER_BOOTSTRAP_RULES (backwards-compat)', () => {
      expect(AGENT_BOOTSTRAP_RULES).toBe(WORKER_BOOTSTRAP_RULES)
    })
  })
})
