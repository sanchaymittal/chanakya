import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter } from './headless-cli.js'

const DEFAULT_GOOSE_MODELS = [
  'configured',
  'claude-4-sonnet',
] as const

export function buildGooseSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  const args = [
    'run',
    '--no-session',
  ]
  if (input.model && input.model !== 'configured') {
    args.push('--model', input.model)
  }
  args.push('-t', input.intent)
  return args
}

export class GooseAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'goose',
      defaultModels: DEFAULT_GOOSE_MODELS,
      buildCommand: (args: AgentAdapterStartArgs) => ({
        command: 'goose',
        args: buildGooseSpawnArgs({ intent: args.intent, model: args.model }),
      }),
    })
  }
}
