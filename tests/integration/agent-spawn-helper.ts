import { expect } from 'vitest'
import type { Agent } from '../../src/agents/index'
import { promises as fs } from 'fs' // Import promises from fs

export async function testAgentSpawnAndWrite(AgentClass: new () => Agent, agentName: string, timeout: number = 90_000) {
  const agentInstance = new AgentClass()
  if (!(await agentInstance.available())) {
    console.log(`SKIP: ${agentName} not installed`)
    return () => {} // Return a no-op cleanup function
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

  return async () => {
    // Cleanup function
    try {
      await fs.unlink('chanakya-test-output.txt')
    } catch (error: any) {
      if (error.code !== 'ENOENT') {
        // Ignore file not found errors
        console.error(`Error cleaning up chanakya-test-output.txt: ${error}`)
      }
    }
  }
}
