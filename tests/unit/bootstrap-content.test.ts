import { describe, it, expect } from 'vitest'
import { AGENT_BOOTSTRAP_RULES } from '../../src/agents/bootstrap-content'

describe('AGENT_BOOTSTRAP_RULES', () => {
  it('does not contain chanakya-harness (orchestrator-only skill must not leak into workers)', () => {
    expect(AGENT_BOOTSTRAP_RULES).not.toContain('chanakya-harness')
  })

  it('retains session-handover skill reference', () => {
    expect(AGENT_BOOTSTRAP_RULES).toContain('session-handover')
  })

  it('retains spawn-agent skill reference', () => {
    expect(AGENT_BOOTSTRAP_RULES).toContain('spawn-agent')
  })
})
