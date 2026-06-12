import type { UdsClient } from '@sanchaymittal/cnk-runtime'
import type { NotifyTarget, AdapterName } from '@sanchaymittal/cnk-adapters'

export type { NotifyTarget }

export interface DispatchInput {
  agent: AdapterName
  intent: string
  cwd?: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  notify?: NotifyTarget[]
}

export interface DispatchOutput {
  subagentId: string
}

export interface CancelOutput {
  ok: boolean
  alreadyTerminal?: boolean
}

export interface TailInput {
  subagentId: string
  since?: number
  limit?: number
}

export interface TailResult {
  events: any[]
  nextCursor: number
  terminalReached: boolean
}

export interface SubscribeInput {
  filter: string
  target: NotifyTarget
  mode?: 'structured' | 'binary'
  signed?: boolean
  oneShot?: boolean
  expiresAt?: string
  consumerLabel?: string
}

export interface SubscribeOutput {
  subId: string
  signingKey: string
  createdAt: string
}

export interface UnsubscribeInput {
  subId: string
}

export interface UnsubscribeOutput {
  ok: boolean
}

export interface ListSubscriptionsInput {}

export interface ListedSub {
  subId: string
  filter: string
  target: NotifyTarget
  mode: 'structured' | 'binary'
  signed: boolean
  oneShot: boolean
  expiresAt: string | null
  lastSeenAt: string | null
  failureCount: number
  status: 'active' | 'quarantined'
  consumerLabel: string | null
  createdAt: string
}

export interface SubPingInput {
  subId: string
}

export interface SubPingOutput {
  ok: boolean
  lastSeenAt: string
}

export interface RotateSigningKeyInput {
  subId: string
}

export interface RotateSigningKeyOutput {
  newSigningKey: string
  oldKeyValidUntil: string
}

export class DaemonClient {
  constructor(private uds: Pick<UdsClient, 'call' | 'close'>) {}

  async dispatch(input: DispatchInput): Promise<string> {
    const r = await this.uds.call<DispatchOutput>('dispatch', input)
    return r.subagentId
  }

  async cancel(subagentId: string, reason?: string): Promise<CancelOutput> {
    return this.uds.call<CancelOutput>('cancel', { subagentId, reason })
  }

  async tail(input: TailInput): Promise<TailResult> {
    return this.uds.call<TailResult>('tail', input)
  }

  async subscribe(input: SubscribeInput): Promise<SubscribeOutput> {
    return this.uds.call<SubscribeOutput>('subscribe', input)
  }

  async unsubscribe(input: UnsubscribeInput): Promise<UnsubscribeOutput> {
    return this.uds.call<UnsubscribeOutput>('unsubscribe', input)
  }

  async listSubscriptions(input?: ListSubscriptionsInput): Promise<ListedSub[]> {
    return this.uds.call<ListedSub[]>('list_subscriptions', input ?? {})
  }

  async subPing(input: SubPingInput): Promise<SubPingOutput> {
    return this.uds.call<SubPingOutput>('sub_ping', input)
  }

  async rotateSigningKey(input: RotateSigningKeyInput): Promise<RotateSigningKeyOutput> {
    return this.uds.call<RotateSigningKeyOutput>('rotate_signing_key', input)
  }

  async close(): Promise<void> {
    await this.uds.close()
  }
}
