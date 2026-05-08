/** CloudEvents 1.0 envelope with cnk-specific extensions (spec §2.2–§2.4). */
export interface CEEnvelope {
  specversion: '1.0'
  id: string
  source: string
  type: 'dev.cnk.subagent.terminal.v1' | 'dev.cnk.subagent.progress.v1' | 'dev.cnk.subagent.dropped.v1'
  subject: string
  time: string
  datacontenttype: 'application/json'
  dataschema: string
  protocolversion: string
  runtime: string
  agent: string
  sequence: string
  traceparent?: string
  tracestate?: string
  recordedtime?: string
  data: Record<string, unknown>
}

export type NotifyTarget =
  | { kind: 'file'; path: string }
  | { kind: 'fifo'; path: string }
  | { kind: 'exec'; cmd: string; args?: string[]; env?: Record<string, string> }
  | { kind: 'http'; url: string }

/** AST node shape for the CESQL-subset filter (spec §4.4). */
export type FilterAST =
  | { kind: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge'; left: FilterAST; right: FilterAST }
  | { kind: 'in'; left: FilterAST; right: FilterAST[] }
  | { kind: 'like'; left: FilterAST; pattern: string }
  | { kind: 'exists'; left: FilterAST }
  | { kind: 'and' | 'or'; left: FilterAST; right: FilterAST }
  | { kind: 'not'; expr: FilterAST }
  | { kind: 'attr'; path: string[] }
  | { kind: 'lit'; value: string | number | boolean | null }

export interface Sub {
  subId: string
  filter: string
  filterAST: FilterAST
  target: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  oneShot: boolean
  signingKey: Buffer
  signingKeyPrev: Buffer | null
  signingKeyPrevValidUntil: string | null
  expiresAt: string | null
  lastSeenAt: string
  lastSeqByObject: Map<string, number>
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export interface SigBundle {
  signature: string
  nonce: string
  timestamp: string
}
