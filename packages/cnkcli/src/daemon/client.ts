import type { UdsClient } from '@sanchaymittal/cnk/dist/transport/uds-client.js'
import type { NotifyTarget } from '@sanchaymittal/cnk/dist/event-protocol/types.js'
import type { AdapterName } from './adapters.js'

export type { NotifyTarget }

export interface DispatchInput {
  agent: AdapterName
  intent: string
  cwd?: string
  model?: string
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Daemon trust boundary requires at least one NotifyTarget. cnkcli supplies
   * a temp-file default in App's dispatch wrapper so callers don't need to
   * think about it. PR #411 follow-up. */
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
