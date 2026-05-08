import type { CEEnvelope } from './types.js'

export interface PubsubOptions { maxDepth: number }

export class Pubsub {
  private queues = new Map<string, CEEnvelope[]>()
  private dropped = new Map<string, Set<number>>()
  constructor(private opts: PubsubOptions) {}

  publish(env: CEEnvelope): void {
    let q = this.queues.get(env.subject)
    if (q === undefined) { q = []; this.queues.set(env.subject, q) }
    q.push(env)
    while (q.length > this.opts.maxDepth) {
      const evicted = q.shift()!
      let d = this.dropped.get(env.subject)
      if (d === undefined) { d = new Set(); this.dropped.set(env.subject, d) }
      d.add(Number(evicted.sequence))
    }
  }

  drain(subject: string): CEEnvelope[] {
    const q = this.queues.get(subject)
    if (q === undefined) return []
    this.queues.delete(subject)
    return q
  }

  takeDroppedSeqs(subject: string): number[] {
    const d = this.dropped.get(subject)
    if (d === undefined) return []
    this.dropped.delete(subject)
    return [...d].sort((a, b) => a - b)
  }
}

let _singleton: Pubsub | null = null

export function getPubsub(): Pubsub {
  if (_singleton === null) {
    const max = Number(process.env.CNK_PUBSUB_MAX_DEPTH ?? '1000')
    _singleton = new Pubsub({ maxDepth: max })
  }
  return _singleton
}

export function _resetPubsubForTests(): void { _singleton = null }
