/**
 * Antigravity adapter — wraps Google's official `agy` CLI in single-prompt
 * print mode. The CLI currently exposes text output, not a structured event
 * stream, so cnk reports stdout lines plus synthetic session usage.
 */

import type { AgentAdapterStartArgs } from '../adapter.js'
import {
  HeadlessCliAgentAdapter,
  type HeadlessCliCommand,
} from './headless-cli.js'

const DEFAULT_MODELS = [
  'auto',
] as const

export interface AntigravityAdapterOptions {
  /**
   * Official Antigravity CLI binary. Defaults to `CNK_ANTIGRAVITY_BIN`, then
   * `agy`.
   */
  command?: string
  /**
   * Timeout accepted by `agy --print-timeout`.
   */
  printTimeout?: string
}

export function buildAntigravityCommand(
  args: AgentAdapterStartArgs,
  options: AntigravityAdapterOptions = {},
): HeadlessCliCommand {
  const command = options.command ?? process.env.CNK_ANTIGRAVITY_BIN ?? 'agy'
  const printTimeout = options.printTimeout ?? '30m0s'
  const cliArgs = [
    '--dangerously-skip-permissions',
    '--print-timeout', printTimeout,
    '--add-dir', args.cwd,
  ]

  if (args.model && args.model !== 'auto') {
    cliArgs.push('--model', args.model)
  }

  // Keep the user prompt in the flag value so prompts beginning with '-' do
  // not become argv flags.
  cliArgs.push(`--print=${args.intent}`)
  return { command, args: cliArgs }
}

function classifyAntigravityZeroExitOutput(stdoutText: string) {
  const lower = stdoutText.toLowerCase()
  if (
    lower.includes('authentication required') &&
    lower.includes('authentication timed out')
  ) {
    return {
      kind: 'auth' as const,
      message: 'antigravity authentication required: run `agy` interactively to sign in',
      retryable: false,
    }
  }

  if (lower.includes('please sign in')) {
    return {
      kind: 'auth' as const,
      message: 'antigravity authentication required: run `agy` interactively to sign in',
      retryable: false,
    }
  }

  return null
}

export class AntigravityAgentAdapter extends HeadlessCliAgentAdapter {
  readonly name = 'antigravity' as const

  constructor(options: AntigravityAdapterOptions = {}) {
    super({
      name: 'antigravity',
      defaultModels: DEFAULT_MODELS,
      buildCommand: (args) => buildAntigravityCommand(args, options),
      classifyZeroExitOutput: classifyAntigravityZeroExitOutput,
    })
  }
}
