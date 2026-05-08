import { startGcTick, stopGcTick } from '../event-protocol/gc.js'
import { getRegistry } from '../event-protocol/registry.js'

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  gcTickHandle: ReturnType<typeof startGcTick>
}

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const reg = getRegistry()
  const gc = startGcTick()
  return {
    inProcess: opts.inProcess ?? false,
    gcTickHandle: gc,
    async close(): Promise<void> {
      stopGcTick()
      reg.shutdown?.()
    },
  }
}
