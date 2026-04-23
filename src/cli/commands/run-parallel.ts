import { RunCoordinator } from '../../coordinator/run-coordinator'

export async function runParallelCommand(
  intents: string[],
  _opts: { agent?: string }
): Promise<void> {
  if (intents.length === 0) {
    console.error('Provide at least one intent. Usage: chanakya run-parallel "task A" "task B" ...')
    process.exit(1)
  }

  console.log(`Chanakya › Spawning ${intents.length} agents in parallel...`)

  const results = await Promise.allSettled(
    intents.map(async (intent): Promise<void> => {
      const coordinator = new RunCoordinator()
      return coordinator.execute({ intent })
    })
  )

  let allOk = true
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      console.log(`\n[${i + 1}/${intents.length}] ✓ completed`)
    } else {
      allOk = false
      console.log(`\n[${i + 1}/${intents.length}] ✗ failed: ${r.reason}`)
    }
  }

  process.exit(allOk ? 0 : 1)
}
