import { v4 as uuidv4 } from 'uuid'
import chalk from 'chalk'
import { dispatchOneTask } from '../../core/dispatch-one-task'
import { loadSubagentTemplate } from '../../runtime/subagent-template-loader'
import type { IntentCategory, PublishMode } from '../../types/task'

export async function spawnAgentCommand(
  name: string,
  prompt: string,
  opts: {
    system?: string
    model?: string
    agent?: string
    type?: IntentCategory
    publishMode?: PublishMode
    json?: boolean
  }
): Promise<void> {
  const runId = uuidv4()
  const agentType = opts.agent ?? 'claude-code'
  const intentCategory: IntentCategory = opts.type ?? 'coding'
  const publishMode: PublishMode = opts.publishMode ?? (opts.type === 'reviewing' ? 'none' : 'pr')

  // System prompt resolution
  let systemText: string | undefined
  let model: string | undefined = opts.model

  if (opts.system) {
    // --system literal: use as-is, skip template lookup
    systemText = opts.system
  } else {
    // Try loading template
    const tpl = await loadSubagentTemplate(name)
    if (tpl) {
      systemText = tpl.body
      // Only use template model if --model not explicitly set
      if (!opts.model && tpl.model) {
        model = tpl.model
      }
    }
  }

  // Construct intent
  const intent = systemText
    ? `<<SYSTEM>>\n${systemText}\n<<END>>\n\n${prompt}`
    : prompt

  try {
    const result = await dispatchOneTask({
      runId,
      taskId: 'spawn',
      name,
      intent,
      agentType,
      baseBranch: 'main',
      model,
      intentCategory,
      publishMode,
    })

    if (opts.json) {
      const lastDecision = result.decisionChain?.[result.decisionChain.length - 1]
      console.log(JSON.stringify({
        runId,
        status: result.status,
        model: lastDecision?.model ?? model,
        agent: lastDecision?.agent ?? agentType,
        prUrl: result.prUrl,
        summary: result.summary,
        decisionChain: result.decisionChain,
      }))
      return
    }

    // TTY + reviewing: colorize BLOCKER/NIT/FINDING lines
    if (process.stdout.isTTY && intentCategory === 'reviewing' && result.summary) {
      for (const line of result.summary.split('\n')) {
        if (line.startsWith('BLOCKER:')) {
          console.log(chalk.red.bold('BLOCKER:') + line.slice('BLOCKER:'.length))
        } else if (line.startsWith('NIT:')) {
          console.log(chalk.yellow('NIT:') + line.slice('NIT:'.length))
        } else if (line.startsWith('FINDING:')) {
          console.log(chalk.cyan('FINDING:') + line.slice('FINDING:'.length))
        } else if (line) {
          console.log(line)
        }
      }
      return
    }

    // Plain output matching _printResult style in run.ts
    const icon = result.status === 'success' ? chalk.green('✓') : chalk.yellow('~')
    console.log(chalk.green(`\n✓ spawn-agent completed`))
    console.log(chalk.dim(`  Run ID:  ${runId}`))
    console.log(`  ${icon} Status: ${result.status}`)
    console.log(chalk.dim(`  Summary: ${result.summary}`))
    if (result.prUrl) {
      console.log(chalk.dim(`  PR:      ${result.prUrl}`))
    }
    console.log()
  } catch (err) {
    console.error(chalk.red('✗ spawn-agent failed:'), err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  }
}
