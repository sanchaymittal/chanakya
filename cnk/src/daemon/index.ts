import { startGcTick, stopGcTick } from '../event-protocol/gc.js'
import { getRegistry } from '../event-protocol/registry.js'
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  gcTickHandle: ReturnType<typeof startGcTick>
  adapters: typeof SUPPORTED_ADAPTERS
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
    adapters: SUPPORTED_ADAPTERS,
    async close(): Promise<void> {
      stopGcTick()
      reg.shutdown?.()
    },
  }
}
