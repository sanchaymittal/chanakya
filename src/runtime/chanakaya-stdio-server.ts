import { v4 as uuidv4 } from 'uuid'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { RunCoordinator } from '../coordinator/run-coordinator'
import { createRun } from '../memory/sqlite'
import type { AgentName } from '../agents/catalog'
import type { IntentCategory, PublishMode } from '../types/task'
import { getVersion } from '../util/version'
import { ToolRegistry } from './mcp-tools'
import { dispatchTool } from './mcp-tools/dispatch'
import { tailTool } from './mcp-tools/tail'
import { cancelTool } from './mcp-tools/cancel'
import { selectTool } from './mcp-tools/select'
import { listAgents } from '../agents/catalog'
import { SDK_ONLY_ADAPTERS } from '../agents/adapters'

const PR_URL_PATTERN = /^https?:\/\//
const MAX_CRITERIA_LENGTH = 2000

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
  /** One RunCoordinator per run, keyed by runId. Holds until process exits. */
  private _coordinators = new Map<string, RunCoordinator>()
  private _registry = new ToolRegistry()

  constructor() {
    this._registerExistingTools()
  }

  /** Public access to registry — used by tests and Wave 2 tool additions. */
  registry(): ToolRegistry {
    return this._registry
  }

  /** Public access to coordinators — needed by tools that look up runs. */
  coordinators(): Map<string, RunCoordinator> {
    return this._coordinators
  }

  private _registerExistingTools(): void {
    this._registry.register(
      {
        name: 'start_run',
        description: 'Create a coordination context. Returns runId for all subsequent calls.',
        inputSchema: { type: 'object', properties: { intent: { type: 'string' }, baseBranch: { type: 'string' } }, required: ['intent'] },
      },
      (input) => this._startRun(input),
    )
    const allAgents = [...new Set([...listAgents(), ...SDK_ONLY_ADAPTERS])]
    this._registry.register(
      {
        name: 'spawn_agent',
        description: 'Spawn one sub-agent. Blocks until complete. Returns summary/diff; set publishMode="pr" to auto-open a PR.',
        inputSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            parentThreadId: { type: 'string' },
            name: { type: 'string' },
            intent: { type: 'string' },
            agent: { type: 'string', enum: [...allAgents, 'auto'] },
            model: { type: 'string', description: 'Optional model override (e.g. gemini-2.5-pro, claude-opus-4-6)' },
            effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'], description: 'Optional effort tier.' },
            skill: { type: 'string', description: 'Optional skill name. Caller is responsible for prepending the skill body to intent if needed.' },
            intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'], description: 'Bench category used for model selection.' },
            publishMode: { type: 'string', enum: ['pr', 'none'], description: 'Optional delivery mode. Default: none for host-facing spawn_agent.' },
          },
          required: ['runId', 'name', 'intent'],
        },
      },
      (input) => this._spawnAgent(input),
    )
    this._registry.register(
      {
        name: 'spawn_agents_parallel',
        description: 'Spawn N agents concurrently. Each returns summary/diff; tasks may opt into publishMode="pr".',
        inputSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            parentThreadId: { type: 'string' },
            tasks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  intent: { type: 'string' },
                  agent: { type: 'string' },
                  model: { type: 'string' },
                  intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
                  publishMode: { type: 'string', enum: ['pr', 'none'] },
                },
                required: ['name', 'intent'],
              },
            },
          },
          required: ['runId', 'tasks'],
        },
      },
      (input) => this._spawnAgentsParallel(input),
    )
    this._registry.register(
      {
        name: 'spawn_reviewer',
        description: 'Spawn a reviewer agent for a PR. Returns approval decision and comments.',
        inputSchema: {
          type: 'object',
          properties: {
            runId: { type: 'string' },
            parentThreadId: { type: 'string' },
            prUrl: { type: 'string' },
            criteria: { type: 'string' },
          },
          required: ['runId', 'prUrl'],
        },
      },
      (input) => this._spawnReviewer(input),
    )
    this._registry.register(
      {
        name: 'get_run_status',
        description: 'Get current status of all tasks in a run.',
        inputSchema: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
      },
      async (input) => this._getRunStatus(input),
    )
    this._registry.register(
      {
        name: 'get_thread_events',
        description: 'Get events for a specific thread.',
        inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'] },
      },
      async (input) => this._getThreadEvents(input),
    )
    // Wave 2 tools (P42)
    this._registry.register(dispatchTool.def, dispatchTool.makeHandler(this))
    this._registry.register(tailTool.def, tailTool.makeHandler(this))
    this._registry.register(cancelTool.def, cancelTool.makeHandler(this))
    this._registry.register(selectTool.def, selectTool.makeHandler(this))
  }

  async handleTool(name: string, input: Record<string, unknown>): Promise<string> {
    if (!this._registry.has(name)) {
      return JSON.stringify({ error: `unknown tool: ${name}` })
    }
    return this._registry.dispatch(name, input)
  }

  async serve(): Promise<void> {
    const server = new Server(
      { name: 'chanakya', version: getVersion() },
      { capabilities: { tools: {} } }
    )
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: this._registry.list() }))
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

  private async _startRun(input: Record<string, unknown>): Promise<string> {
    const runId = uuidv4()
    const intent = String(input.intent ?? '')
    const baseBranch = String(input.baseBranch ?? 'main')

    createRun(runId, intent, baseBranch)

    const coordinator = new RunCoordinator()
    await coordinator.initialize({ runId, intent, baseBranch })
    this._coordinators.set(runId, coordinator)

    return JSON.stringify({ runId })
  }

  private async _spawnAgent(input: Record<string, unknown>): Promise<string> {
    const { runId, parentThreadId, name, intent, agent: agentType = 'auto', model, intentCategory, publishMode } = input as {
      runId: string
      parentThreadId?: string
      name: string
      intent: string
      agent?: string
      model?: string
      intentCategory?: IntentCategory
      publishMode?: PublishMode
    }

    if (!runId || typeof runId !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: runId is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }
    if (!name || typeof name !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: name is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }
    if (!intent || typeof intent !== 'string') {
      return JSON.stringify({ status: 'failure', error: 'Validation Error: intent is required and must be a string.', diff: '', summary: '', artifacts: [] })
    }

    const coordinator = this._coordinators.get(runId)
    if (!coordinator) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId, diff: '', summary: '', artifacts: [] })

    try {
      const result = await coordinator.spawnTask({
        name,
        intent,
        agentType: agentType as AgentName | 'auto',
        model: model as string | undefined,
        intentCategory,
        publishMode,
        parentThreadId,
      })
      return JSON.stringify(result)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ taskId: uuidv4(), status: 'failure', diff: '', summary: '', artifacts: [], error })
    }
  }

  private async _spawnAgentsParallel(input: Record<string, unknown>): Promise<string> {
    const { runId, parentThreadId, tasks } = input as {
      runId: string
      parentThreadId?: string
      tasks: Array<{
        name: string
        intent: string
        agent?: string
        model?: string
        intentCategory?: IntentCategory
        publishMode?: PublishMode
      }>
    }
    const results = await Promise.all(
      tasks.map(t =>
        this._spawnAgent({
          runId,
          parentThreadId,
          name: t.name,
          intent: t.intent,
          agent: t.agent ?? 'auto',
          model: t.model,
          intentCategory: t.intentCategory,
          publishMode: t.publishMode,
        })
          .then(r => JSON.parse(r) as SpawnAgentResult)
      )
    )
    return JSON.stringify(results)
  }

  private async _spawnReviewer(input: Record<string, unknown>): Promise<string> {
    const { runId, parentThreadId, prUrl, criteria = '' } = input as {
      runId: string; parentThreadId?: string; prUrl: string; criteria?: string
    }

    if (!PR_URL_PATTERN.test(String(prUrl))) {
      return JSON.stringify({ status: 'failure', error: 'Invalid prUrl: must start with http:// or https://' })
    }

    const safeCriteria = String(criteria).replace(/[\x0A\x0D]/g, ' ').slice(0, MAX_CRITERIA_LENGTH)

    const coordinator = this._coordinators.get(runId)
    if (!coordinator) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })

    const reviewTaskId = uuidv4()
    const reviewName = `review-${reviewTaskId.slice(0, 8)}`
    const reviewIntent = [
      `Review the pull request at: ${prUrl}`,
      `Use 'gh pr diff ${prUrl}' to read the changes.`,
      safeCriteria ? `Review criteria: ${safeCriteria}` : '',
      `When done, call task_complete with a JSON summary: {"approved": true/false, "comments": ["..."]}`,
    ].filter(Boolean).join(' ')

    try {
      const result = await coordinator.spawnTask({
        name: reviewName,
        intent: reviewIntent,
        agentType: 'auto',
        parentThreadId,
      })
      // Audit ref: F-16 (2026-04-29) — result.summary is free-form natural language from task_complete.
      // Agents do not reliably emit valid JSON. Use structured shape only when the shape
      // exactly matches { approved: boolean, comments: string[] }; otherwise fall back to
      // denied + raw summary so callers always get a defined verdict.
      let approved = false
      let comments: string[] = []
      try {
        const parsed: unknown = JSON.parse(result.summary)
        if (
          parsed !== null &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          typeof (parsed as Record<string, unknown>).approved === 'boolean' &&
          Array.isArray((parsed as Record<string, unknown>).comments)
        ) {
          approved = (parsed as { approved: boolean; comments: string[] }).approved
          comments = (parsed as { approved: boolean; comments: string[] }).comments
        } else {
          // Shape mismatch — deny by default and surface the raw summary as a comment
          comments = [result.summary || '']
        }
      } catch {
        // Not JSON — deny by default
        comments = [result.summary || '']
      }
      return JSON.stringify({ status: result.status, taskId: result.taskId, approved, comments, prUrl })
    } catch (err) {
      return JSON.stringify({ status: 'failure', taskId: reviewTaskId, approved: false, comments: [String(err)], prUrl })
    }
  }

  private _getRunStatus(input: Record<string, unknown>): string {
    const { runId } = input as { runId: string }
    const coordinator = this._coordinators.get(runId)
    if (!coordinator) return JSON.stringify({ status: 'failure', error: 'run not found: ' + runId })
    const tasks = coordinator.taskGraph().allNodes().map(node => ({
      taskId: node.taskId,
      name: node.name,
      status: node.status === 'completed' ? 'success' : node.status === 'failed' ? 'failure' : node.status,
      prUrl: undefined as string | undefined,
      summary: node.summary,
      diff: node.diff,
      error: node.failureReason,
    }))
    return JSON.stringify({ status: 'success', tasks })
  }

  private _getThreadEvents(input: Record<string, unknown>): string {
    const { threadId } = input as { threadId: string }
    if (!threadId) return JSON.stringify({ error: 'threadId is required' })
    const { getThreadEvents } = require('../memory/sqlite')
    const events = getThreadEvents(threadId)
    return JSON.stringify({ status: 'success', events })
  }

}
