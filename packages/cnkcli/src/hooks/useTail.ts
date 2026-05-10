import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { tailEvents } from '../render/phase.js'
import { jsonlPath } from '../render/paths.js'
import type { AgentEvent } from '../render/types.js'

export function loadTailEvents(subagentId: string): AgentEvent[] {
  return tailEvents(subagentId)
}

export function useTail(subagentId: string | null): AgentEvent[] {
  const [events, setEvents] = useState<AgentEvent[]>(() =>
    subagentId ? loadTailEvents(subagentId) : [],
  )
  useEffect(() => {
    if (!subagentId) { setEvents([]); return }
    const refresh = (): void => setEvents(loadTailEvents(subagentId))
    refresh()
    let watcher: ReturnType<typeof watch> | null = null
    try { watcher = watch(jsonlPath(subagentId), { persistent: false }, refresh) } catch { /* file absent */ }
    return () => { try { watcher?.close() } catch { /* ignore */ } }
  }, [subagentId])
  return events
}
