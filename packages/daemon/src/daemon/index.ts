import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { SUPPORTED_ADAPTERS } from '@sanchaymittal/cnk-adapters'
import { bootStores, closeStores, startGcTick, stopGcTick } from '@sanchaymittal/cnk-event'
import {
  acquireSingletonLock,
  homeCnk,
  readSingletonLockOwner,
  releaseSingletonLock,
  singletonLockDir,
  sockPath as defaultSockPath,
  startRpcServer,
  writeCnkdJson,
  type HandlerMap,
} from '@sanchaymittal/cnk-runtime'
import { HANDLERS } from './handlers.js'

const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }
const LOCK_HANDOFF_TIMEOUT_MS = 5_000

export interface StartDaemonOptions {
  inProcess?: boolean
  socketPath?: string
  registerPing?: boolean
  onShutdown?: () => void | Promise<void>
}

export interface DaemonHandle {
  close(): Promise<void>
  inProcess: boolean
  socketPath?: string
  adapters: typeof SUPPORTED_ADAPTERS
  /** Number of UDS handler invocations currently awaiting a result. Used by
   * graceful drain on SIGTERM. Returns 0 in inProcess mode (no RPC server). */
  inFlightCount(): number
}

function parsePid(value: string | undefined): number | null {
  const pid = Number.parseInt(value ?? '', 10)
  return Number.isFinite(pid) && pid > 0 ? pid : null
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function acquireDaemonLifetimeLock(lockDir: string): Promise<void> {
  const bootstrapParentPid = parsePid(process.env.CNK_DAEMON_BOOTSTRAP_PARENT_PID)
  const startedAt = Date.now()

  for (;;) {
    const { acquired, ownerPid } = await acquireSingletonLock(lockDir)
    if (acquired || ownerPid === process.pid) return

    if (
      bootstrapParentPid &&
      ownerPid === bootstrapParentPid &&
      Date.now() - startedAt < LOCK_HANDOFF_TIMEOUT_MS
    ) {
      const currentOwner = await readSingletonLockOwner(lockDir)
      if (currentOwner === process.pid) return
      await sleep(25)
      continue
    }

    throw new Error(`another cnk daemon owns the singleton lock (pid ${ownerPid})`)
  }
}

export async function startDaemon(opts: StartDaemonOptions = {}): Promise<DaemonHandle> {
  let stopRpc: (Awaited<ReturnType<typeof startRpcServer>>) | null = null
  let socketPath: string | undefined
  let ownsSingletonLock = false

  // Write cnkd.json BEFORE bootStores so concurrent clients see the daemon
  // process is alive even while stores hydrate (can take 10-60s on large
  // JSONL state — 1k+ subagent records). Client's waitForReady gates on
  // cnkd.json AND a sock-connect probe, so it waits for sock binding before
  // declaring ready. If bootStores throws, the process dies and isAlive(pid)
  // returns false → client's heal-stale path cleans up cnkd.json + sock.
  if (opts.socketPath || !opts.inProcess) {
    await mkdir(homeCnk(), { recursive: true })
    await acquireDaemonLifetimeLock(singletonLockDir())
    ownsSingletonLock = true
    socketPath = opts.socketPath ?? defaultSockPath()
    writeCnkdJson({ pid: process.pid, version: pkg.version, sockPath: socketPath })
  }

  try {
    await bootStores()
    startGcTick()

    if (socketPath) {
      // Each HANDLERS entry has a specific input type; HandlerMap accepts
      // (params: any). Two-step cast (unknown → HandlerMap) widens without
      // losing route-name keys.
      const handlers: HandlerMap = { ...HANDLERS } as unknown as HandlerMap
      if (opts.registerPing) handlers.ping = async (p: { msg: string }) => ({ pong: p.msg })
      if (opts.onShutdown) {
        handlers.shutdown = async () => {
          setImmediate(() => { void opts.onShutdown?.() })
          return { ok: true }
        }
      }
      stopRpc = await startRpcServer(socketPath, handlers)
    }

    return {
      inProcess: opts.inProcess ?? false,
      socketPath,
      adapters: SUPPORTED_ADAPTERS,
      inFlightCount(): number { return stopRpc ? stopRpc.inFlightCount() : 0 },
      async close(): Promise<void> {
        if (stopRpc) await stopRpc()
        stopGcTick()
        await closeStores()
        if (ownsSingletonLock) {
          await releaseSingletonLock(singletonLockDir())
          ownsSingletonLock = false
        }
      },
    }
  } catch (err) {
    if (stopRpc) await stopRpc()
    stopGcTick()
    await closeStores()
    if (ownsSingletonLock) {
      await releaseSingletonLock(singletonLockDir())
      ownsSingletonLock = false
    }
    throw err
  }
}
