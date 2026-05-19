import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { readAllEvents, tailEvents } from '../render/phase.js'
import { jsonlPath } from '../render/paths.js'
import type { AgentEvent } from '../render/types.js'

export type TailReadMode = 'tail' | 'full'

export function loadTailEvents(subagentId: string, mode: TailReadMode = 'tail'): AgentEvent[] {
  return mode === 'full' ? readAllEvents(subagentId) : tailEvents(subagentId)
}

export function useTail(subagentId: string | null, mode: TailReadMode = 'tail'): AgentEvent[] {
  const [state, setState] = useState<{ subagentId: string | null; mode: TailReadMode; events: AgentEvent[] }>(() => ({
    subagentId,
    mode,
    events: subagentId ? loadTailEvents(subagentId, mode) : [],
  }))
  const events = state.subagentId === subagentId && state.mode === mode
    ? state.events
    : subagentId ? loadTailEvents(subagentId, mode) : []
  useEffect(() => {
    if (!subagentId) {
      setState({ subagentId: null, mode, events: [] })
      return
    }
    const refresh = (): void => setState({ subagentId, mode, events: loadTailEvents(subagentId, mode) })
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
  }, [subagentId, mode])
  return events
}
