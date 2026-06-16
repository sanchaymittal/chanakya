/**
 * Antigravity adapter — wraps Google's official `agy` CLI in single-prompt
 * print mode. The CLI currently exposes text output, not a structured event
 * stream, so cnk reports stdout lines plus synthetic session usage.
 */

import type { AgentAdapterStartArgs } from '../adapter.js'
import type { AppliedSpec, SubagentSpec, SubagentPersona } from '../spec.js'
import {
  HeadlessCliAgentAdapter,
  type HeadlessCliCommand,
} from './headless-cli.js'

const DEFAULT_MODELS = [
  'auto',
] as const

const ANTIGRAVITY_PERSONA_PREFIX: Record<SubagentPersona, string> = {
  explorer: 'Operate as an explorer subagent: read-heavy exploration. Investigate and report; avoid edits unless asked.',
  reviewer: 'Operate as a reviewer subagent: read-only critique. Do not edit files; return findings with file:line references.',
  planner: 'Operate as a planner subagent: produce a step-by-step plan; do not edit files.',
  worker: 'Operate as a worker subagent: execute the task end-to-end and verify your work before finishing.',
  custom: '',
}

/**
 * agy has no persona/skill config surface, so persona + project contract are
 * prepended to the --print intent (fidelity 'prompt-only'). Returns '' when no
 * spec → intent unchanged. Skills are omitted (agy has no skill mechanism).
 */
export function buildAntigravityPersonaPrefix(spec: SubagentSpec | undefined): string {
  if (!spec) return ''
  const parts: string[] = []
  if (spec.persona === 'custom' && spec.personaPrompt) parts.push(spec.personaPrompt)
  else if (spec.persona && spec.persona !== 'custom') parts.push(ANTIGRAVITY_PERSONA_PREFIX[spec.persona])
  else if (spec.personaPrompt) parts.push(spec.personaPrompt)
  if (spec.projectContext?.contractText) parts.push(`Project contract:\n${spec.projectContext.contractText}`)
  return parts.join('\n\n')
}

/**
 * Honest fidelity report for antigravity. Persona/context are prompt-only;
 * skills have no agy mechanism. For confined specs cnk passes agy's native
 * --sandbox, which hardens terminal execution, but file-tool path confinement
 * remains unsupported by the per-run CLI surface. Only costBudget.model maps.
 */
export function buildAntigravityAppliedSpec(spec: SubagentSpec | undefined): AppliedSpec {
  const persona = spec?.persona ?? 'worker'
  const confMode = spec?.confinement?.mode ?? 'unconfined'
  const terminalSandboxed = confMode !== 'unconfined'
  const hasContext = Boolean(spec?.projectContext?.contractText)
  const unsupported: string[] = []
  if (spec?.skills?.preload && spec.skills.preload.length > 0) unsupported.push('skills')
  if (terminalSandboxed) unsupported.push('confinement.fileAccess')
  if (spec?.costBudget?.effort) unsupported.push('costBudget.effort')
  if (spec?.costBudget?.maxTurns !== undefined) unsupported.push('costBudget.maxTurns')
  if (spec?.costBudget?.ephemeral) unsupported.push('costBudget.ephemeral')
  if (spec?.costBudget?.maxConcurrency !== undefined) unsupported.push('costBudget.maxConcurrency')
  if (spec?.costBudget?.maxDepth !== undefined) unsupported.push('costBudget.maxDepth')
  const ceiling = Math.max(0, (terminalSandboxed ? 0.45 : 0.4) - unsupported.length * 0.1)
  return {
    persona: { requested: spec?.persona, appliedAs: persona, fidelity: 'prompt-only' },
    projectContext: { method: hasContext ? 'prompt-prepend' : 'none', globalMemorySuppressed: false },
    skills: { preloaded: [], method: 'unsupported' },
    confinement: { mode: confMode, enforcedBy: terminalSandboxed ? 'os-sandbox' : 'none' },
    costBudget: { model: spec?.costBudget?.model, effort: spec?.costBudget?.effort, ephemeral: false },
    ceiling,
    unsupported,
  }
}

function buildAntigravityConfinementPrefix(args: AgentAdapterStartArgs): string {
  const mode = args.spec?.confinement?.mode
  if (mode === 'read-only') {
    return [
      'Confinement contract:',
      `- Workspace root: ${args.cwd}`,
      '- Read and inspect only. Do not create, edit, delete, move, or rename files.',
      '- Do not read or write paths outside the workspace root.',
      '- If the task requires edits or broader access, stop and explain the blocked action.',
    ].join('\n')
  }
  if (mode === 'workspace-write') {
    return [
      'Confinement contract:',
      `- Workspace root: ${args.cwd}`,
      '- Treat this as the only writable workspace.',
      '- Do not read or write paths outside the workspace root.',
      '- Use relative paths from the workspace root when editing.',
    ].join('\n')
  }
  return ''
}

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
  const confMode = args.spec?.confinement?.mode
  const cliArgs: string[] = []

  if (confMode === 'read-only' || confMode === 'workspace-write') {
    cliArgs.push('--sandbox')
  }

  // agy exposes no per-run permission preset for --print. Keep unattended
  // auto-approval for write-capable runs, but omit it for read-only runs.
  if (confMode !== 'read-only') {
    cliArgs.push('--dangerously-skip-permissions')
  }

  cliArgs.push(
    '--print-timeout', printTimeout,
    '--add-dir', args.cwd,
  )

  const model = args.spec?.costBudget?.model ?? args.model
  if (model && model !== 'auto') {
    cliArgs.push('--model', model)
  }

  // Prepend persona + project contract to the prompt (agy has no config surface);
  // keep it in the flag value so prompts beginning with '-' do not become argv flags.
  const prefix = [
    buildAntigravityPersonaPrefix(args.spec),
    buildAntigravityConfinementPrefix(args),
  ].filter(Boolean).join('\n\n')
  const promptText = prefix ? `${prefix}\n\n${args.intent}` : args.intent
  cliArgs.push(`--print=${promptText}`)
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

  planSpec(spec: SubagentSpec | undefined, _args: AgentAdapterStartArgs): AppliedSpec {
    return buildAntigravityAppliedSpec(spec)
  }
}
