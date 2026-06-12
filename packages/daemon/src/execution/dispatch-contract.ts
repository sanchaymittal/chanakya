import path from 'node:path'
import {
  EFFORT_ORDER,
  SUPPORTED_ADAPTERS,
  supportsNativeChildRoute,
  type AdapterName,
} from '@sanchaymittal/cnk-adapters'
import { type DispatchInput } from './dispatch.js'
import { normalizeSkillManifest } from '../harness/skills.js'

const VALID_PERMISSION_MODES = ['default', 'plan', 'acceptEdits', 'bypassPermissions'] as const
const VALID_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const
const VALID_ROUTE_PREFERENCES = ['auto', 'relay', 'native'] as const
const INTENT_MAX_BYTES = 262144 // 256 KB

export function validateDispatchInput(args: Record<string, unknown>): DispatchInput {
  if (typeof args['intent'] !== 'string' || args['intent'].length === 0) {
    throw new Error('intent must be a non-empty string')
  }
  if (args['intent'].length > INTENT_MAX_BYTES) {
    throw new Error(`intent exceeds maximum length of ${INTENT_MAX_BYTES} characters`)
  }
  if (typeof args['agent'] !== 'string' || !(SUPPORTED_ADAPTERS as readonly string[]).includes(args['agent'])) {
    throw new Error(`agent must be one of: ${SUPPORTED_ADAPTERS.join(', ')}`)
  }
  if (args['cwd'] !== undefined) {
    if (typeof args['cwd'] !== 'string') {
      throw new Error('cwd must be a string')
    }
    if (!path.isAbsolute(args['cwd'])) {
      throw new Error('cwd must be an absolute, canonical path (no .., symlinks resolving outside root)')
    }
    const segments = args['cwd'].split(/[/\\]/)
    if (segments.includes('..') || segments.includes('.')) {
      throw new Error('cwd must be an absolute, canonical path (no .., symlinks resolving outside root)')
    }
  }
  if (args['permissionMode'] !== undefined) {
    if (!(VALID_PERMISSION_MODES as readonly string[]).includes(args['permissionMode'] as string)) {
      throw new Error(`permissionMode must be one of: ${VALID_PERMISSION_MODES.join(', ')}`)
    }
  }
  if (args['sandboxMode'] !== undefined) {
    if (!(VALID_SANDBOX_MODES as readonly string[]).includes(args['sandboxMode'] as string)) {
      throw new Error(`sandboxMode must be one of: ${VALID_SANDBOX_MODES.join(', ')}`)
    }
  }
  if (args['parentAgent'] !== undefined) {
    if (typeof args['parentAgent'] !== 'string' || !(SUPPORTED_ADAPTERS as readonly string[]).includes(args['parentAgent'])) {
      throw new Error(`parentAgent must be one of: ${SUPPORTED_ADAPTERS.join(', ')}`)
    }
  }
  if (args['routePreference'] !== undefined) {
    if (!(VALID_ROUTE_PREFERENCES as readonly string[]).includes(args['routePreference'] as string)) {
      throw new Error(`routePreference must be one of: ${VALID_ROUTE_PREFERENCES.join(', ')}`)
    }
    if (args['routePreference'] === 'native') {
      if (args['parentAgent'] === undefined) {
        throw new Error('routePreference native requires parentAgent to be set')
      }
      if (args['parentAgent'] !== args['agent']) {
        throw new Error('routePreference native requires parentAgent to match agent')
      }
      if (!supportsNativeChildRoute(args['agent'] as AdapterName)) {
        throw new Error(`routePreference native is not supported for ${String(args['agent'])}`)
      }
    }
  }
  if (args['effort'] !== undefined) {
    if (!(EFFORT_ORDER as readonly string[]).includes(args['effort'] as string)) {
      throw new Error(`effort must be one of: ${EFFORT_ORDER.join(', ')}`)
    }
  }
  if (args['retryPolicy'] !== undefined) {
    if (typeof args['retryPolicy'] !== 'object' || args['retryPolicy'] === null) {
      throw new Error('retryPolicy must be an object')
    }
    const policy = args['retryPolicy'] as Record<string, unknown>
    // maxRetries is required when retryPolicy is passed — matches the MCP JSON schema.
    if (policy['maxRetries'] === undefined) {
      throw new Error('retryPolicy.maxRetries is required')
    }
    if (typeof policy['maxRetries'] !== 'number' || policy['maxRetries'] < 0 || !Number.isInteger(policy['maxRetries'])) {
      throw new Error('retryPolicy.maxRetries must be a non-negative integer')
    }
  }
  if (args['worktreeBase'] !== undefined) {
    if (typeof args['worktreeBase'] !== 'string' || args['worktreeBase'].length === 0) {
      throw new Error('worktreeBase must be a non-empty string')
    }
    if (args['worktreeBase'].startsWith('-')) {
      throw new Error('worktreeBase must not start with "-"')
    }
  }
  const skillManifestInput = args['skillManifest'] ?? args['skills']
  // Trust boundary — strip ALL underscore-prefixed fields. These are
  // internal flags (e.g. _subagentId, _skipSetup, _inProcess, _adapterOptions)
  // used by trusted internal callers (daemon spawning a child, tests
  // injecting mock options). Untrusted UDS/CLI/MCP callers must not be able
  // to set them — _subagentId would let them target another subagent's
  // JSONL, _skipSetup would skip audit-trail events, _inProcess would
  // bypass spec §6.2 detached spawn.
  const cleaned: Record<string, unknown> = {}
  for (const k of Object.keys(args)) {
    if (!k.startsWith('_') && k !== 'skillManifest' && k !== 'skills') cleaned[k] = args[k]
  }
  if (skillManifestInput !== undefined) {
    const normalized = normalizeSkillManifest(skillManifestInput)
    if (normalized.length > 0) {
      cleaned.skillManifest = normalized
    }
  }
  // Notify is required at the trust boundary — orchestrators MUST commit to a
  // push-delivery target so the inbound channel is owned by the harness/OS,
  // not a polling loop burning model tokens.
  if (!Array.isArray(cleaned.notify) || cleaned.notify.length === 0) {
    throw new Error(
      'notify[] required: pass at least one NotifyTarget {kind:"exec",cmd} | {kind:"file",path} — orchestrators MUST use push delivery (zero-token-burn architecture). Prefer exec for true push.',
    )
  }
  return cleaned as unknown as DispatchInput
}
