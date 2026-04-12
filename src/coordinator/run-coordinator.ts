import { v4 as uuidv4 } from 'uuid'
import { Sandbox } from '../runtime/sandbox'
import { Session } from '../runtime/session'
import { ToolRegistry } from '../runtime/tool-registry'
import { Harness } from '../runtime/harness'
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
import type { CodingAgent } from '../agents/index'
import type { WorkOutput } from '../types/artifacts'
import type { ContextPacket } from '../types/task'

export interface RunCoordinatorOptions {
  intent: string
  agent?: 'claude-code' | 'gemini' | 'auto'
  model?: string
  baseBranch?: string
}

export class RunCoordinator {
  async execute(opts: RunCoordinatorOptions): Promise<WorkOutput> {
    const runId = uuidv4()
    const taskId = uuidv4()
    const { intent, model, baseBranch = 'main' } = opts
    const agentType = opts.agent ?? 'auto'

    // Create isolated worktree
    const sandbox = await Sandbox.create(runId, taskId, baseBranch)

    // Create session (JSONL log + completion flag)
    const session = new Session(runId, taskId)
    session.append('run_started', { runId, intent, ts: new Date().toISOString() })
    session.append('task_created', { taskId, agent: agentType, ts: new Date().toISOString() })

    // Assemble toolset scoped to this sandbox + session
    const toolset = ToolRegistry.assemble(sandbox, session)

    // Pick coding agent
    const agent = await this._selectAgent(agentType, model)

    // Run harness — captures diff and session events
    const harness = new Harness()
    let output: WorkOutput
    try {
      const contextPacket: ContextPacket = {
        runGoal: intent,
        taskName: 'root',
        taskId: 'root',
        taskIntent: intent,
      }
      output = await harness.run(agent, toolset, session, sandbox, contextPacket)
    } finally {
      // Always clean up the worktree
      await sandbox.remove().catch(() => { /* best-effort */ })
    }

    session.append('run_complete', {
      runId,
      status: output.status,
      ts: new Date().toISOString(),
    })

    return output
  }

  private async _selectAgent(type: string, model?: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent(model)
      if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent(model)
      if (await c.available()) return c
    } else {
      // auto: try gemini first (no model override), then claude
      const g = new GeminiAgent()
      if (await g.available()) return g
      const c = new ClaudeAgent()
      if (await c.available()) return c
    }
    throw new Error(
      'No coding agent available. Install gemini-cli (https://github.com/google-gemini/gemini-cli) or claude CLI.'
    )
  }
}
