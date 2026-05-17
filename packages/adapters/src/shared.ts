export type BurnRouteType = 'relay' | 'native' | 'usage'
export type BurnTerminalKind = 'done' | 'error' | 'cancelled' | 'timeout' | 'usage'

export interface NotifyTargetFile {
  kind: 'file'
  path: string
}

export interface NotifyTargetExec {
  kind: 'exec'
  cmd: string
  args?: string[]
  env?: Record<string, string>
}

export type NotifyTarget = NotifyTargetFile | NotifyTargetExec

export interface SkillManifestEntry {
  name: string
  path?: string
  note?: string
  contentHash?: string
}

export interface ParentContext {
  harness?: string
  sessionId?: string
  threadId?: string
  callId?: string
  [k: string]: unknown
}

export const TERMINAL_TYPES: ReadonlySet<string> = new Set(['done', 'error', 'agent_init_failed'])
