import type { AgentAdapterStartArgs } from '../adapter.js'
import { HeadlessCliAgentAdapter, type HeadlessCliCommand } from './headless-cli.js'

const DEFAULT_OPENHANDS_MODELS = [
  'configured',
  'gpt-4o',
  'claude-sonnet-4-5-20250929',
] as const

export function buildOpenHandsCommand(input: {
  intent: string
  model?: string
  env?: NodeJS.ProcessEnv
}): HeadlessCliCommand {
  const args = [
    '--headless',
    '--always-approve',
  ]
  const env = { ...(input.env ?? process.env) }
  if (input.model && input.model !== 'configured') {
    args.push('--override-with-envs')
    env.LLM_MODEL = input.model
  }
  args.push('-t', input.intent)
  return {
    command: 'openhands',
    args,
    env,
  }
}

export class OpenHandsAgentAdapter extends HeadlessCliAgentAdapter {
  constructor() {
    super({
      name: 'openhands',
      defaultModels: DEFAULT_OPENHANDS_MODELS,
      buildCommand: (args: AgentAdapterStartArgs) => buildOpenHandsCommand({
        intent: args.intent,
        model: args.model,
      }),
    })
  }
}
