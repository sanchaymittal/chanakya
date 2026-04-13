import { expect } from 'vitest'
import type { Agent } from '../../src/agents/index'

export async function testAgentSpawnAndWrite(AgentClass: new () => Agent, agentName: string, timeout: number = 90_000) {
  const agentInstance = new AgentClass()
  if (!(await agentInstance.available())) {
    console.log(`SKIP: ${agentName} not installed`)
    return
  }

  const { RunCoordinator } = await import('../../src/coordinator/run-coordinator')
  const coordinator = new RunCoordinator()
  const output = await coordinator.execute({
    intent: "write the text 'hello from chanakya' to a file called chanakya-test-output.txt",
    agent: agentName,
  })

  expect(output.status).toBe('success')
  expect(output.diff).toBeTruthy()
  expect(output.diff).toContain('chanakya-test-output.txt')
}
