import { v4 as uuidv4 } from 'uuid'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { Sandbox } from './sandbox'
import { Session } from './session'
import { Harness } from './harness'
import { ToolRegistry } from './tool-registry'
import { GeminiAgent } from '../agents/gemini-agent'
import { ClaudeAgent } from '../agents/claude-agent'
import { createRun } from '../memory/sqlite'
import type { CodingAgent } from '../agents/index'
import { z } from 'zod' // Import zod for schema validation

const PR_URL_PATTERN = /^https?:\/\//
const MAX_CRITERIA_LENGTH = 2000

// New constant for improvement specialties
const IMPROVEMENT_SPECIALTIES = [
  'security',
  'architecture',
  'resilience',
  'test-coverage',
  'open-ended',
]

interface TaskRecord {
  taskId: string
  name: string
  status: 'running' | 'success' | 'failure'
  prUrl?: string
  diff?: string
  summary?: string
  artifacts?: string[]
  error?: string
}

interface RunContext {
  intent: string
  baseBranch: string
  tasks: Map<string, TaskRecord>
}

export interface SpawnAgentResult {
  taskId: string
  status: 'success' | 'failure'
  prUrl?: string
  diff: string
  summary: string
  artifacts: string[]
  error?: string
}

export class ChanakayaStdioServer {
  private _runs = new Map<string, RunContext>()

  async handleTool(name: string, input: Record<string, unknown>): Promise<string> {
    switch (name) {
      case 'start_run':     return this._startRun(input)
      case 'spawn_agent':   return this._spawnAgent(input)
      case 'spawn_agents_parallel': return this._spawnAgentsParallel(input)
      case 'spawn_reviewer': return this._spawnReviewer(input)
      case 'get_run_status': return this._getRunStatus(input)
      case 'spawn_improvement_run': return this._spawnImprovementRun(input) // Added new tool handler
      default: return JSON.stringify({ error: `unknown tool: ${name}` })
    }
  }

  async serve(): Promise<void> {
    const server = new Server(
      { name: 'chanakya', version: '1.0.0' },
      { capabilities: { tools: {} } }
    )
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFINITIONS }))
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const { name, arguments: args } = req.params
      try {
        const result = await this.handleTool(name, (args ?? {}) as Record<string, unknown>)
        let isError = false
        try {
          const parsed = JSON.parse(result) as Record<string, unknown>
          isError = parsed['status'] === 'failure' || 'error' in parsed
        } catch { /* non-JSON result — treat as success */ }
        return { content: [{ type: 'text' as const, text: result }], isError }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ status: 'failure', error: msg }) }],
          isError: true,
        }
      }
    })
    const transport = new StdioServerTransport()
    await server.connect(transport)
  }

  private _startRun(input: Record<string, unknown>): string {
    const runId = uuidv4()
    const intent = String(input.intent ?? '')
    const baseBranch = String(input.baseBranch ?? 'main')
    this._runs.set(runId, { intent, baseBranch, tasks: new Map() })
    createRun(runId, intent)
    return JSON.stringify({ runId })
  }

  private async _spawnAgent(input: Record<string, unknown>): Promise<string> {
    const { runId, name, intent, agent: agentType = 'auto' } = input as {
      runId: string; name: string; intent: string; agent?: string
    }

    // Explicit validation for required fields
    if (!runId || typeof runId !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: runId is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }
    if (!name || typeof name !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: name is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }
    if (!intent || typeof intent !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: intent is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }
    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, diff: '', summary: '', artifacts: [] })

    const taskId = uuidv4()
    const record: TaskRecord = { taskId, name, status: 'running' }
    run.tasks.set(taskId, record)

    try {
      const result = await this._runOneTask(runId, taskId, name, intent, String(agentType), run.baseBranch)
      Object.assign(record, { status: result.status, prUrl: result.prUrl, diff: result.diff, summary: result.summary, artifacts: result.artifacts, error: result.error })
      return JSON.stringify(result)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      record.status = 'failure'
      record.error = error
      return JSON.stringify({ taskId, status: 'failure', diff: '', summary: '', artifacts: [], error })
    }
  }

  private async _spawnAgentsParallel(input: Record<string, unknown>): Promise<string> {
    const { runId, tasks } = input as {
      runId: string
      tasks: Array<{ name: string; intent: string; agent?: string }>
    }
    const results = await Promise.all(
      tasks.map(t =>
        this._spawnAgent({ runId, name: t.name, intent: t.intent, agent: t.agent ?? 'auto' })
          .then(r => JSON.parse(r) as SpawnAgentResult)
      )
    )
    return JSON.stringify(results)
  }

  private async _spawnReviewer(input: Record<string, unknown>): Promise<string> {
    const { runId, prUrl, criteria = '' } = input as {
      runId: string; prUrl: string; criteria?: string
    }

    if (!PR_URL_PATTERN.test(String(prUrl))) {
      return JSON.stringify({ status: 'failure', error: 'Invalid prUrl: must start with http:// or https://' })
    }

    const safeCriteria = String(criteria).replace(/[\x0A\x0D]/g, ' ').slice(0, MAX_CRITERIA_LENGTH)

    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })

    const taskId = uuidv4()
    const reviewIntent = [
      `Review the pull request at: ${prUrl}`,
      `Use 'gh pr diff ${prUrl}' to read the changes.`,
      safeCriteria ? `Review criteria: ${safeCriteria}` : '',
      `When done, call task_complete with a JSON summary: {"approved": true/false, "comments": ["..."]}`,
    ].filter(Boolean).join(' ')

    const record: TaskRecord = { taskId, name: `review-${taskId.slice(0, 8)}`, status: 'running' }
    run.tasks.set(taskId, record)

    try {
      const result = await this._runOneTask(runId, taskId, record.name, reviewIntent, 'auto', run.baseBranch)
      record.status = result.status
      let approved = false
      let comments: string[] = []
      try {
        const parsed = JSON.parse(result.summary)
        approved = Boolean(parsed.approved)
        comments = Array.isArray(parsed.comments) ? parsed.comments : []
      } catch {
        comments = [result.summary]
      }
      return JSON.stringify({ status: result.status, taskId, approved, comments, prUrl })
    } catch (err) {
      record.status = 'failure'
      return JSON.stringify({ status: 'failure', taskId, approved: false, comments: [String(err)], prUrl })
    }
  }

  private _getRunStatus(input: Record<string, unknown>): string {
    const { runId } = input as { runId: string }
    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })
    const tasks = Array.from(run.tasks.values()).map(t => ({
      taskId: t.taskId,
      name: t.name,
      status: t.status,
      prUrl: t.prUrl,
      summary: t.summary,
      diff: t.diff,
      error: t.error,
    }))
    return JSON.stringify({ status: 'success', tasks })
  }

  // New method for spawn_improvement_run
  private async _spawnImprovementRun(input: Record<string, unknown>): Promise<string> {
    const { runId, model = 'gemini-2.5-pro' } = input as {
      runId: string;
      model?: string;
    }

    const run = this._runs.get(runId)
    if (!run) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, agents: [] })

    // Define the intent strings based on the spec
    const intents: Record<string, string> = {
      security: `You are the security specialist for Chanakya. Scope: injection, sandbox escape, input validation. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).`,
      architecture: `You are the architecture specialist for Chanakya. Scope: coupling, dead code, boundary violations. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).`,
      resilience: `You are the resilience specialist for Chanakya. Scope: error handling gaps, crash paths, missing timeouts. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).`,
      'test-coverage': `You are the test-coverage specialist for Chanakya. Scope: missing tests, weak assertions. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).`,
      'open-ended': `You are the open-ended improvement specialist for Chanakya. Scope: highest-impact issue you find. Use your superpowers skills, mempalace, and graphify. Implement fixes, push a PR, call task_complete(prUrl).`,
    }

    const agentPromises = IMPROVEMENT_SPECIALTIES.map(async (specialty) => {
      const intent = intents[specialty]
      const taskId = uuidv4()
      const name = `improve-${specialty}-${taskId.slice(0, 8)}`
      const record: TaskRecord = { taskId, name, status: 'running' }
      run.tasks.set(taskId, record)

      try {
        // Reuse the existing _runOneTask method
        const result = await this._runOneTask(runId, taskId, name, intent, 'auto', run.baseBranch)
        Object.assign(record, { status: result.status, prUrl: result.prUrl, diff: result.diff, summary: result.summary, artifacts: result.artifacts, error: result.error })
        return { specialty, status: result.status, prUrl: result.prUrl, summary: result.summary, error: result.error }
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err)
        record.status = 'failure'
        record.error = error
        return { specialty, status: 'failure', summary: '', error }
      }
    })

    // Use Promise.allSettled as per the spec
    const results = await Promise.allSettled(agentPromises)

    const formattedResults = results.map((result, index) => {
      const specialty = IMPROVEMENT_SPECIALTIES[index]
      if (result.status === 'fulfilled') {
        // Handle the fulfilled promise value
        const { status, prUrl, summary, error } = result.value
        return { specialty, status, prUrl, summary, error }
      } else {
        // Handle promise rejection
        const errorMsg = result.reason instanceof Error ? result.reason.message : String(result.reason)
        return { specialty, status: 'failed', summary: '', error: errorMsg }
      }
    })

    return JSON.stringify({ runId, agents: formattedResults })
  }


  private async _runOneTask(
    runId: string, taskId: string, name: string, intent: string,
    agentType: string, baseBranch: string
  ): Promise<SpawnAgentResult> {
    const sandbox = await Sandbox.create(runId, taskId, baseBranch)
    const session = new Session(runId, taskId)
    const toolset = ToolRegistry.assemble(sandbox, session)
    const agent = await this._selectAgent(agentType)
    const harness = new Harness()
    const output = await harness.run(agent, toolset, session, sandbox, {
      runGoal: intent, taskName: name, taskId, taskIntent: intent,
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
        `Automated task by chanakya

**Intent:** ${intent}

**Summary:** ${output.summary}`
      )
    } catch (e) {
      console.error(`Failed to create PR for task ${taskId}:`, e)
      // push/PR failure is non-fatal
    }

    await sandbox.remove().catch(() => {})
    return { taskId, status: 'success', prUrl, diff, summary: output.summary, artifacts: output.artifacts ?? [] }
  }

  private async _selectAgent(type: string): Promise<CodingAgent> {
    if (type === 'gemini') {
      const g = new GeminiAgent(); if (await g.available()) return g
    } else if (type === 'claude-code') {
      const c = new ClaudeAgent(); if (await c.available()) return c
    } else {
      const g = new GeminiAgent(); if (await g.available()) return g
      const c = new ClaudeAgent(); if (await c.available()) return c
    }
    throw new Error('No coding agent available. Install gemini-cli or claude CLI.')
  }
}

const TOOL_DEFINITIONS = [
  { name: 'start_run', description: 'Create a coordination context. Returns runId for all subsequent calls.', inputSchema: { type: 'object', properties: { intent: { type: 'string' }, baseBranch: { type: 'string' } }, required: ['intent'] } },
  { name: 'spawn_agent', description: 'Spawn one sub-agent. Blocks until complete. Pushes branch and creates PR on success.', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, name: { type: 'string' }, intent: { type: 'string' }, agent: { type: 'string', enum: ['gemini', 'claude-code', 'auto'] } }, required: ['runId', 'name', 'intent'] } },
  { name: 'spawn_agents_parallel', description: 'Spawn N agents concurrently. Each creates its own PR.', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, tasks: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, intent: { type: 'string' }, agent: { type: 'string' } }, required: ['name', 'intent'] } } }, required: ['runId', 'tasks'] } },
  { name: 'spawn_reviewer', description: 'Spawn a reviewer agent for a PR. Returns approval decision and comments.', inputSchema: { type: 'object', properties: { runId: { type: 'string' }, prUrl: { type: 'string' }, criteria: { type: 'string' } }, required: ['runId', 'prUrl'] } },
  { name: 'get_run_status', description: 'Get current status of all tasks in a run.', inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] } },
  // New tool definition for spawn_improvement_run
  {
    name: 'spawn_improvement_run',
    description: 'Spawn 5 parallel specialized Gemini Pro agents to analyze and improve the Chanakya codebase. Each agent covers a distinct domain: security, architecture, resilience, test-coverage, open-ended.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        model: { type: 'string', description: 'Gemini model to use (default: gemini-2.5-pro)' },
      },
      required: ['runId'],
    },
  },
]

