import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter } from './headless-cli.js'

const DEFAULT_AMP_MODELS = [
  'configured',
] as const

export function buildAmpSpawnArgs(input: {
  intent: string
  model?: string
}): string[] {
  if (input.model && input.model !== 'configured') {
    throw new Error(`amp does not accept cnk model overrides; use Amp settings/modes instead: ${input.model}`)
  }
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
        args: buildAmpSpawnArgs({ intent: args.intent, model: args.model }),
      }),
    })
  }
}
