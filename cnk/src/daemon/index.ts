export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
}

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  return {
    inProcess: opts.inProcess ?? false,
    async close(): Promise<void> { /* phase A no-op */ },
  }
}
