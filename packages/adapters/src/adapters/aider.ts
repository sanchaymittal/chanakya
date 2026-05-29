import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter } from './headless-cli.js'

const DEFAULT_AIDER_MODELS = [
  'configured',
  'gpt-5',
] as const

export function buildAiderSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  const args = [
    '--yes-always',
    '--no-auto-commits',
    '--no-dirty-commits',
  ]
  if (input.model && input.model !== 'configured') {
    args.push('--model', input.model)
  }
  args.push('--message', input.intent)
  return args
}

export class AiderAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'aider',
      defaultModels: DEFAULT_AIDER_MODELS,
      buildCommand: (args: AgentAdapterStartArgs) => ({
        command: 'aider',
        args: buildAiderSpawnArgs({ intent: args.intent, model: args.model }),
      }),
    })
  }
}
