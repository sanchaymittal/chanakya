import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter } from './headless-cli.js'

const DEFAULT_AUGGIE_MODELS = [
  'configured',
  'sonnet',
] as const

export function buildAuggieSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  const args = [
    '--print',
    '--quiet',
    '--allow-indexing',
    '--dont-save-session',
  ]
  if (input.model && input.model !== 'configured') {
    args.push('--model', input.model)
  }
  args.push(input.intent)
  return args
}

export class AuggieAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'auggie',
      defaultModels: DEFAULT_AUGGIE_MODELS,
      buildCommand: (args: AgentAdapterStartArgs) => ({
        command: 'auggie',
        args: buildAuggieSpawnArgs({ intent: args.intent, model: args.model }),
      }),
    })
  }
}
