import chalk from 'chalk'
import { listModels } from '../../agents/list'
import type { Effort } from '../../agents/registry'

const VALID_INTENTS = ['coding', 'reasoning', 'reviewing', 'text', 'image']
const VALID_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export async function listModelsCommand(opts: {
  intent?: string
  effort?: string
  json?: boolean
}): Promise<void> {
  if (opts.intent && !VALID_INTENTS.includes(opts.intent)) {
    console.error(chalk.red(`Invalid intent "${opts.intent}". Valid: ${VALID_INTENTS.join(', ')}`))
    process.exit(1)
  }
  if (opts.effort && !VALID_EFFORTS.includes(opts.effort as Effort)) {
    console.error(chalk.red(`Invalid effort "${opts.effort}". Valid: ${VALID_EFFORTS.join(', ')}`))
    process.exit(1)
  }

  const results = await listModels({
    intent: opts.intent,
    effort: opts.effort as Effort | undefined,
  })

  if (opts.json) {
    console.log(JSON.stringify(results, null, 2))
    return
  }

  if (results.length === 0) {
    console.log(chalk.yellow('No models match the given filters.'))
    return
  }

  const col = (s: string, w: number) => s.padEnd(w)
  console.log(chalk.dim(col('agent', 20) + col('model', 38) + col('effort', 8) + 'status'))
  console.log(chalk.dim('─'.repeat(80)))

  for (const r of results) {
    const status =
      r.available && r.quotaOk
        ? chalk.green('✓ available')
        : r.available
          ? chalk.yellow('~ quota exhausted')
          : chalk.red('✗ not installed')
    console.log(col(r.agent, 20) + col(r.model, 38) + col(r.effort, 8) + status)
  }
}
