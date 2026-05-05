import { selectAgent } from '../../agents/catalog'
import { loadChanakyaConfig } from '../../core/dispatch-one-task'
import type { ChanakayaStdioServer } from '../chanakaya-stdio-server'
import type { ToolDefinition, ToolHandler } from './registry'

const def: ToolDefinition = {
  name: 'select',
  description: 'Pure scorer query. Returns the {agent, model, effort, intentCategory} that selectAgent would pick for an intent + hints. Side-effect free. Used by the subagent wrapper to seed routing decisions before dispatching.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: { type: 'string' },
      hints: {
        type: 'object',
        properties: {
          provider: { type: 'string', description: 'Pin a specific agent name.' },
          model: { type: 'string' },
          effort: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh', 'max'] },
          intentCategory: { type: 'string', enum: ['coding', 'reasoning', 'reviewing', 'text', 'image'] },
          exclude: { type: 'array', items: { type: 'string' }, description: 'Agents to exclude (e.g. quota-exhausted).' },
        },
      },
    },
    required: ['intent'],
  },
}

function makeHandler(_server: ChanakayaStdioServer): ToolHandler {
  return async (input) => {
    const intent = String(input.intent ?? '')
    if (!intent) {
      return JSON.stringify({ status: 'failure', error: 'intent is required and must be a non-empty string' })
    }
    const hints = (input.hints as Record<string, unknown> | undefined) ?? {}
    const provider = hints.provider as string | undefined
    const modelHint = hints.model as string | undefined
    const effort = (hints.effort as string | undefined) ?? 'medium'
    const intentCategory = (hints.intentCategory as string | undefined) ?? 'coding'
    const exclude = (hints.exclude as string[] | undefined) ?? []
    try {
      const config = await loadChanakyaConfig()
      const decision = await selectAgent(provider, modelHint, {
        intent: intentCategory, // Bench scorer keys off intent category, not free-text brief.
        effort,
        config,
        benchProvider: {
          name: 'mock',
          fetchBenches: async () => [],
          listCategories: async () => [],
        },
        excludeAgents: exclude,
        isPinned: Boolean(provider && provider !== 'auto'),
      })
      return JSON.stringify({
        status: 'success',
        agent: decision.name,
        model: decision.model,
        effort,
        intentCategory,
        reasoning: { pinHonored: Boolean(provider), excludeApplied: exclude },
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return JSON.stringify({ status: 'failure', error: msg })
    }
  }
}

export const selectTool = { def, makeHandler }
