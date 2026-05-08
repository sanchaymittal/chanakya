import { createRequire } from 'node:module'
import { startGcTick, stopGcTick } from '../event-protocol/gc.js'
import { getRegistry } from '../event-protocol/registry.js'
import { SUPPORTED_ADAPTERS } from '../adapters/index.js'
import { startRpcServer } from '../rpc/server.js'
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
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const reg = getRegistry()
  const gc = startGcTick()
  let stopRpc: (() => Promise<void>) | null = null
  let socketPath: string | undefined

  if (opts.socketPath || !opts.inProcess) {
    socketPath = opts.socketPath ?? defaultSockPath()
    const handlers: Record<string, (p: any) => Promise<unknown>> = { ...HANDLERS } as never
    if (opts.registerPing) handlers.ping = async (p: { msg: string }) => ({ pong: p.msg })
    stopRpc = await startRpcServer(socketPath, handlers as never)
    writeCnkdJson({ pid: process.pid, version: pkg.version, sockPath: socketPath })
  }

  return {
    inProcess: opts.inProcess ?? false,
    socketPath,
    gcTickHandle: gc,
    adapters: SUPPORTED_ADAPTERS,
    async close(): Promise<void> {
      if (stopRpc) await stopRpc()
      stopGcTick()
      reg.shutdown?.()
    },
  }
}
