import type { UdsClient } from '@sanchaymittal/cnk/dist/client/uds-client.js'
import type { AdapterName } from './adapters.js'

export interface DispatchInput {
  agent: AdapterName
  intent: string
  cwd?: string
  model?: string
  permissionMode?: 'default' | 'plan' | 'acceptEdits' | 'bypassPermissions'
  sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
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
