import { v4 as uuidv4 } from 'uuid'
import { RunCoordinator } from '../../coordinator/run-coordinator'
import { createRun } from '../../memory/sqlite'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'
import type { AgentName } from '../../agents/catalog'
import type { Effort, IntentCategory, PublishMode } from '../../types/task'

const def: ToolDefinition = {
  name: 'dispatch',
  description: 'One-call dispatch: creates a run and spawns one task. Returns final summary, diff, PR url, cost. Use spawn_agent + start_run for multi-task DAGs.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string', description: 'Natural-language task description.' },
      agent: { type: 'string', enum: ['gemini', 'claude-code', 'antigravity', 'opencode', 'codex', 'auto'], description: 'Optional agent pin. Default: auto-select via scorers.' },
      model: { type: 'string', description: 'Optional model override.' },
      effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Optional token-budget tier.' },
      skill: { type: 'string', description: 'Optional skill name. The caller is responsible for prepending the skill body to `intent` if needed.' },
      intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
      publishMode: { type: 'string', enum: ['pr', 'none'], description: 'Default: pr.' },
      baseBranch: { type: 'string', description: 'Default: main.' },
      taskName: { type: 'string', description: 'Optional human-readable name. Default: derived from intent.' },
    },
    required: ['intent'],
  },
}

function makeHandler(server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const intent = String(input.intent ?? '')
    if (!intent) {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: intent is required and must be a non-empty string.', diff: '', summary: '', artifacts: [] })
    }
    const baseBranch = String(input.baseBranch ?? 'main')
    const agent = (input.agent as string | undefined) ?? 'auto'
    const model = input.model as string | undefined
    const effort = input.effort as Effort | undefined
    const intentCategory = input.intentCategory as IntentCategory | undefined
    const publishMode = (input.publishMode as PublishMode | undefined) ?? 'pr'
    const taskName = (input.taskName as string | undefined) ?? deriveName(intent)

    const runId = uuidv4()
    try {
      createRun(runId, intent, baseBranch)
      const coordinator = new RunCoordinator()
      await coordinator.initialize({ runId, intent, baseBranch })
      server.coordinators().set(runId, coordinator)

      const result = await coordinator.spawnTask({
        name: taskName,
        intent,
        agentType: agent as AgentName | 'auto',
        model,
        intentCategory,
        publishMode,
        ...(effort ? { effort } : {}),
      })

      return JSON.stringify({ runId, ...result })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ runId, status: 'failure', error: msg, diff: '', summary: '', artifacts: [] })
    }
  }
}

function deriveName(intent: string): string {
  return intent.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task'
}

export const dispatchTool = { def, makeHandler }
