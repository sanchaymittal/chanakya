import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { Harness } from '../runtime/harness'
import { ToolRegistry } from '../runtime/tool-registry'
import { selectAgent } from '../agents/catalog'
import type { RunBus } from '../runtime/run-bus'
import type { TaskGraph } from '../runtime/task-graph'

export interface DispatchOneTaskInput {
  runId: string
  taskId: string
  name: string
  intent: string
  agentType: string
  baseBranch: string
  model?: string
  keepSandbox?: boolean
  // Coordination tools (optional)
  bus?: RunBus
  graph?: TaskGraph
  /** Test-injection hooks. Production code leaves these undefined. */
  _harness?: { run: Harness['run'] }
  _sandboxFactory?: typeof Sandbox.create
}

export interface DispatchOneTaskResult {
  taskId: string
  status: 'success' | 'failure'
  prUrl?: string
  diff: string
  summary: string
  artifacts: string[]
  error?: string
  _sandbox?: Sandbox
}

export async function dispatchOneTask(input: DispatchOneTaskInput): Promise<DispatchOneTaskResult> {
  const { runId, taskId, name, intent, agentType, baseBranch, model } = input
  const sandboxCreate = input._sandboxFactory ?? Sandbox.create
  const sandbox = await sandboxCreate(runId, taskId, baseBranch)
  const session = new Session(runId, taskId)
  
  const toolset = input.bus && input.graph
    ? ToolRegistry.assembleWithCoordination(sandbox, session, input.bus, input.graph, runId)
    : ToolRegistry.assemble(sandbox, session)
  
  // Scorer configuration for auto-selection
  const agent = await selectAgent(agentType, model, {
    intent,
    effort: 'medium',
    config: {},
    benchProvider: { 
      name: 'mock', 
      fetchBenches: async () => [], 
      listCategories: async () => [] 
    },
  })
  
  const harness = input._harness ?? new Harness()
  const output = await harness.run(agent, toolset, session, sandbox, {
    runGoal: intent,
    taskName: name,
    taskId,
    taskIntent: intent,
  })

  if (output.status === 'failure' || (output.status === 'partial' && !output.diff)) {
    await sandbox.remove().catch(() => {})
    return { taskId, status: 'failure', diff: '', summary: output.summary, artifacts: [], error: output.summary }
  }

  await sandbox.commitAll(`chanakya: ${name} (${taskId.slice(0, 8)})`)
  const diff = await sandbox.diffSinceBase().catch(() => '')

  let prUrl: string | undefined
  try {
    await sandbox.push()
    prUrl = await sandbox.createPR(
      `chanakya: ${name}`,
      `Automated task by chanakya\n\n**Intent:** ${intent}\n\n**Summary:** ${output.summary}`
    )
  } catch (e) {
    console.error(`Failed to create PR for task ${taskId}:`, e)
  }

  if (!input.keepSandbox) {
    await sandbox.remove().catch(() => {})
  }
  
  return { 
    taskId, 
    status: 'success', 
    prUrl, 
    diff, 
    summary: output.summary, 
    artifacts: output.artifacts ?? [],
    _sandbox: input.keepSandbox ? sandbox : undefined
  }
}
