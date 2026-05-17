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

export class DaemonClient {
  constructor(private uds: Pick<UdsClient, 'call' | 'close'>) {}

  async dispatch(input: DispatchInput): Promise<string> {
    const r = await this.uds.call<DispatchOutput>('dispatch', input)
    return r.subagentId
  }

  async cancel(subagentId: string, reason?: string): Promise<CancelOutput> {
    return this.uds.call<CancelOutput>('cancel', { subagentId, reason })
  }

  async close(): Promise<void> {
    await this.uds.close()
  }
}
