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
