import { RunCoordinator } from '../../coordinator/run-coordinator'
import type { RunCoordinatorOptions } from '../../coordinator/run-coordinator'
import type { WorkOutput } from '../../types/artifacts'

export async function runParallelCommand(
  intents: string[],
  opts: { agent?: string }
): Promise<void> {
  if (intents.length === 0) {
    console.error('Provide at least one intent. Usage: chanakya run-parallel "task A" "task B" ...')
    process.exit(1)
  }

  console.log(`Chanakya › Spawning ${intents.length} agents in parallel...`)

  const agentType = (opts.agent ?? 'auto') as RunCoordinatorOptions['agent']

  const results = await Promise.allSettled(
    intents.map(async (intent): Promise<WorkOutput> => {
      const coordinator = new RunCoordinator()
      return coordinator.execute({ intent, agent: agentType })
    })
  )

  let allOk = true
  for (let i = 0; i < results.length; i++) {
    const r = results[i]
    if (r.status === 'fulfilled') {
      const ok = r.value.status !== 'failure'
      if (!ok) allOk = false
      const symbol = ok ? '✓' : '✗'
      console.log(`\n[${i + 1}/${intents.length}] ${symbol} ${r.value.status}`)
      console.log(`  Summary: ${r.value.summary}`)
      if (r.value.diff) {
        console.log(`  Diff: ${r.value.diff.split('\n').length} lines`)
      }
    } else {
      allOk = false
      console.log(`\n[${i + 1}/${intents.length}] ✗ failed: ${r.reason}`)
    }
  }

  process.exit(allOk ? 0 : 1)
}
