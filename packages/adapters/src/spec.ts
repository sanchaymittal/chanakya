/**
 * SubagentSpec — the dimensions that drive subagent quality, routed by each
 * adapter to its native subagent mechanism. AppliedSpec is the adapter's honest
 * report of what it actually honored (mirrors AdapterStreamContract).
 * See docs/research/50-ideal-subagent-contract-design.md.
 */

export type SubagentPersona = 'worker' | 'explorer' | 'reviewer' | 'planner' | 'custom'

export interface SubagentSpec {
  persona?: SubagentPersona
  personaPrompt?: string
  projectContext?: {
    contractText?: string
    contractPath?: string
    /** Default behavior is to suppress; set true to load the user's ~/.claude/CLAUDE.md. */
    loadGlobalUserMemory?: boolean
  }
  skills?: {
    preload?: string[]
    available?: string[]
  }
  confinement?: {
    mode: 'read-only' | 'workspace-write' | 'unconfined'
    writableRoots?: string[]
    isolation?: 'none' | 'worktree'
    network?: boolean
  }
  costBudget?: {
    model?: string
    effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    maxTurns?: number
    ephemeral?: boolean
    maxConcurrency?: number
    maxDepth?: number
  }
}

export type PersonaFidelity = 'native' | 'reproduced' | 'prompt-only' | 'unsupported'
export type ContextMethod = 'native-inject' | 'prompt-prepend' | 'none'
export type SkillsMethod = 'native-preload' | 'config-enable' | 'unsupported'
export type ConfinementEnforcer = 'os-sandbox' | 'permission-rules' | 'external-jail' | 'none'

export interface AppliedSpec {
  persona: { requested?: string; appliedAs: string; fidelity: PersonaFidelity }
  projectContext: { method: ContextMethod; globalMemorySuppressed: boolean }
  skills: { preloaded: string[]; method: SkillsMethod }
  confinement: { mode: string; enforcedBy: ConfinementEnforcer }
  costBudget: { model?: string; effort?: string; ephemeral: boolean; appliedConcurrency?: number }
  /** 0..1 config-fidelity estimate for this dispatch. */
  ceiling: number
  /** Dimension keys this adapter could not honor. */
  unsupported: string[]
}

/**
 * Default AppliedSpec for adapters without planSpec — everything unsupported so
 * the daemon never assumes fidelity it did not get.
 */
export function emptyAppliedSpec(): AppliedSpec {
  return {
    persona: { appliedAs: 'none', fidelity: 'unsupported' },
    projectContext: { method: 'none', globalMemorySuppressed: false },
    skills: { preloaded: [], method: 'unsupported' },
    confinement: { mode: 'unconfined', enforcedBy: 'none' },
    costBudget: { ephemeral: false },
    ceiling: 0,
    unsupported: ['persona', 'projectContext', 'skills', 'confinement', 'costBudget'],
  }
}

import type { AgentAdapter, AgentAdapterStartArgs } from './adapter.js'
import type { SkillManifestEntry } from './shared.js'

/** Call the adapter's planSpec if it implements one, else the honest default. */
export function resolveAppliedSpec(
  adapter: AgentAdapter,
  spec: SubagentSpec | undefined,
  args: AgentAdapterStartArgs,
): AppliedSpec {
  return adapter.planSpec ? adapter.planSpec(spec, args) : emptyAppliedSpec()
}

/**
 * Back-compat: fold the deprecated `skillManifest` into `spec.skills.available`
 * unless the caller already set it. Pure; returns a new spec.
 */
export function mergeLegacySkillManifest(
  spec: SubagentSpec,
  skillManifest: readonly SkillManifestEntry[] | undefined,
): SubagentSpec {
  if (!skillManifest || skillManifest.length === 0) return spec
  if (spec.skills?.available && spec.skills.available.length > 0) return spec
  return {
    ...spec,
    skills: { ...spec.skills, available: skillManifest.map((s) => s.name) },
  }
}
