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
    // Install watcher BEFORE refresh to close the race window where the daemon
    // could append between read and watch attach. Same anti-pattern as PR #405.
    // If file doesn't exist yet (subagent just dispatched), retry once after 200ms.
    let watcher: ReturnType<typeof watch> | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    try {
      watcher = watch(jsonlPath(subagentId), { persistent: false }, refresh)
    } catch {
      retryTimer = setTimeout(() => {
        try {
          watcher = watch(jsonlPath(subagentId), { persistent: false }, refresh)
          refresh()
        } catch { /* give up; selection change will retrigger effect */ }
      }, 200)
    }
    refresh()
    return () => {
      if (retryTimer) clearTimeout(retryTimer)
      try { watcher?.close() } catch { /* ignore */ }
    }
  }, [subagentId])
  return events
}
