import { rm } from 'node:fs/promises'
import { releaseSingletonLock } from './singleton-lock.js'
import { singletonLockDir, sockPath, registryPath } from '../runtime/state-paths.js'
import { closeStores } from '../event-protocol/registry.js'

export interface DrainOptions {
  timeoutMs: number
  countInFlight: () => number
  onTimeout: () => void
  pollMs?: number
}

export async function drainAndExit(opts: DrainOptions): Promise<void> {
  const start = Date.now()
  const poll = opts.pollMs ?? 25
  while (opts.countInFlight() > 0) {
    if (Date.now() - start >= opts.timeoutMs) { opts.onTimeout(); return }
    await new Promise((r) => setTimeout(r, poll))
  }
}

// ---------------------------------------------------------------------------
// Spec §16 graceful shutdown — file cleanup (steps 3–8).
// Steps 1+2 (stop IPC + drain) are handled by the caller (daemon-cmd.ts)
// via drainAndExit + handle.close() before this function is called.
// ---------------------------------------------------------------------------

let _shuttingDown = false

/**
 * Spec §16 steps 3–8: flush stores, release singleton lock, remove daemon
 * registry + sock + heal residue.
 *
 * Idempotent — re-entering short-circuits to a no-op.
 *
 * Callers MUST already have stopped new IPC connections and drained in-flight
 * RPCs (spec §16 steps 1+2) before calling this function.
 */
export async function gracefulShutdown(reason: 'sigterm' | 'sigint' | 'rpc' | 'error' = 'sigterm'): Promise<void> {
  if (_shuttingDown) return
  _shuttingDown = true
  console.error(`[cnk] graceful shutdown initiated (reason=${reason})`)

  // 3. Flush all control-plane logs (syncIfDirty on each store).
  try {
    await closeStores()
  } catch (err) {
    console.error(`[cnk] closeStores error during shutdown: ${(err as Error)?.message}`)
  }

  // 4. Compaction is opportunistic (best-effort) — compactor.maybeCompact runs
  //    inline after each mutation. No additional snapshot trigger needed here.

  // 5+6+7+8: file cleanup (all force/idempotent).
  const lockDir = singletonLockDir()
  await Promise.all([
    releaseSingletonLock(lockDir),                              // 5. cnkd.lock.d
    rm(registryPath(), { force: true }),                        // 6. cnkd.json
    rm(sockPath(), { force: true }),                            // 7. cnkd.sock (belt-and-suspenders; stopRpc also unlinks)
    rm(lockDir + '.next', { recursive: true, force: true }),    // 8. heal residue
  ])

  console.error('[cnk] graceful shutdown complete')
}

/** Reset the idempotency flag. Test-only. */
export function _resetGracefulShutdownForTests(): void {
  _shuttingDown = false
}
