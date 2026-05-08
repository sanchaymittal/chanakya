import { createRequire } from 'node:module'
import { startGcTick, stopGcTick } from '../event-protocol/gc.js'
import { getRegistry } from '../event-protocol/registry.js'
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'
import { startRpcServer, type HandlerMap } from '../rpc/server.js'
import { HANDLERS } from './handlers.js'
import { writeCnkdJson } from './cnkd-json.js'
import { sockPath as defaultSockPath } from '../client/paths.js'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
  registerPing?: boolean
}

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  socketPath?: string
  gcTickHandle: ReturnType<typeof startGcTick>
  adapters: typeof SUPPORTED_ADAPTERS
  /** Number of UDS handler invocations currently awaiting a result. Used by
   * graceful drain on SIGTERM. Returns 0 in inProcess mode (no RPC server). */
  inFlightCount(): number
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const reg = getRegistry()
  const gc = startGcTick()
  let stopRpc: (Awaited<ReturnType<typeof startRpcServer>>) | null = null
  let socketPath: string | undefined

  if (opts.socketPath || !opts.inProcess) {
    socketPath = opts.socketPath ?? defaultSockPath()
    // Each HANDLERS entry has a specific input type; HandlerMap accepts
    // (params: any). Two-step cast (unknown → HandlerMap) widens without
    // losing route-name keys, replacing the prior `as never` short-circuit
    // that fully erased type info.
    const handlers: HandlerMap = { ...HANDLERS } as unknown as HandlerMap
    if (opts.registerPing) handlers.ping = async (p: { msg: string }) => ({ pong: p.msg })
    stopRpc = await startRpcServer(socketPath, handlers)
    writeCnkdJson({ pid: process.pid, version: pkg.version, sockPath: socketPath })
  }

  return {
    inProcess: opts.inProcess ?? false,
    socketPath,
    gcTickHandle: gc,
    adapters: SUPPORTED_ADAPTERS,
    inFlightCount(): number { return stopRpc ? stopRpc.inFlightCount() : 0 },
    async close(): Promise<void> {
      if (stopRpc) await stopRpc()
      stopGcTick()
      reg.shutdown?.()
    },
  }
}
