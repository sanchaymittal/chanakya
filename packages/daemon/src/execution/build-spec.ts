/**
 * buildEffectiveSpec — the daemon constructs the SubagentSpec it passes to
 * adapter.start(), so adapter config-fidelity activates end-to-end. Merges any
 * caller-supplied input.spec over daemon defaults: persona 'worker', the repo
 * contract (AGENTS.md/CLAUDE.md from runCwd) injected as projectContext with the
 * operator's global memory suppressed, confinement from sandboxMode + worktree
 * isolation, and costBudget from effort/model.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mergeLegacySkillManifest, type SubagentSpec } from '@sanchaymittal/cnk-adapters'
import type { DispatchInput } from './dispatch.js'

const MAX_CONTRACT_BYTES = 32_768

function mapSandboxToConfinement(
  m: DispatchInput['sandboxMode'],
): 'read-only' | 'workspace-write' | 'unconfined' | undefined {
  if (m === 'read-only') return 'read-only'
  if (m === 'workspace-write') return 'workspace-write'
  if (m === 'danger-full-access') return 'unconfined'
  return undefined
}

function readProjectContract(runCwd: string): string | undefined {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const p = join(runCwd, name)
    try {
      if (existsSync(p)) {
        const text = readFileSync(p, 'utf8')
        return text.length > MAX_CONTRACT_BYTES ? text.slice(0, MAX_CONTRACT_BYTES) : text
      }
    } catch { /* unreadable contract → treat as absent */ }
  }
  return undefined
}

export function buildEffectiveSpec(
  input: DispatchInput,
  runCwd: string,
  isWorktree: boolean,
  resolvedModel: string | undefined,
): SubagentSpec {
  const base: SubagentSpec = input.spec ?? {}
  const contractText = base.projectContext?.contractText ?? readProjectContract(runCwd)
  const withSkills = mergeLegacySkillManifest(base, input.skillManifest)
  return {
    ...withSkills,
    persona: base.persona ?? 'worker',
    projectContext: {
      ...base.projectContext,
      ...(contractText !== undefined ? { contractText } : {}),
      loadGlobalUserMemory: base.projectContext?.loadGlobalUserMemory ?? false,
    },
    confinement: {
      mode: base.confinement?.mode ?? mapSandboxToConfinement(input.sandboxMode) ?? 'workspace-write',
      isolation: base.confinement?.isolation ?? (isWorktree ? 'worktree' : 'none'),
      ...(base.confinement?.writableRoots ? { writableRoots: base.confinement.writableRoots } : {}),
      ...(base.confinement?.network !== undefined ? { network: base.confinement.network } : {}),
    },
    costBudget: {
      ...base.costBudget,
      effort: (base.costBudget?.effort ?? input.effort) as 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined,
      model: base.costBudget?.model ?? resolvedModel,
    },
  }
}
