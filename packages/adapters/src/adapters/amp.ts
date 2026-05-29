import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter } from './headless-cli.js'

const DEFAULT_AMP_MODELS = [
  'configured',
] as const

export function buildAmpSpawnArgs(input: {
  intent: string
}): string[] {
  return [
    '--dangerously-allow-all',
    '--execute',
    input.intent,
  ]
}

export class AmpAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'amp',
      defaultModels: DEFAULT_AMP_MODELS,
      buildCommand: (args: AgentAdapterStartArgs) => ({
        command: 'amp',
        args: buildAmpSpawnArgs({ intent: args.intent }),
      }),
    })
  }
}
