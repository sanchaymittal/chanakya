import { RunCoordinator } from '../../coordinator/run-coordinator'

export async function runParallelCommand(
  intents: string[],
  opts: { agent?: string }
): Promise<void> {
  if (intents.length === 0) {
    console.error('Provide at least one intent. Usage: chanakya run-parallel "task A" "task B" ...')
    process.exit(1)
  }

  console.log(`Chanakya › Spawning ${intents.length} agents in parallel...`)

  const agentType = (opts.agent ?? 'auto') as import('../../agents/catalog').AgentName | 'auto'

  const results = await Promise.allSettled(
    intents.map(async (intent) => {
      const coordinator = new RunCoordinator()
      return coordinator.execute({ intent, agent: agentType })
    })
  )

  let allOk = true
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      const icon = r.value.finalStatus === 'failure' ? '✗' : '✓'
      if (r.value.finalStatus === 'failure') allOk = false
      console.log(`\n[${i + 1}/${intents.length}] ${icon} ${r.value.finalStatus}`)
    } else {
      allOk = false
      console.log(`\n[${i + 1}/${intents.length}] ✗ failed: ${r.reason}`)
    }
  }

  process.exit(allOk ? 0 : 1)
}
