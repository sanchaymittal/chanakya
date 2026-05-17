import { useEffect, useState } from 'react'
import { watch, statSync } from 'node:fs'
import { listLiveSubagents, defaultIsAlive } from '../render/pids.js'
import { tailEvents, classifyPhase, lastEventTs, readAllUsageEvents } from '../render/phase.js'
import { jsonlDir, jsonlPath } from '../render/paths.js'
import { getIntent } from '../render/intent.js'
import type { Phase, SubagentPid } from '../render/types.js'

export interface SubRow extends SubagentPid {
  phase: Phase
  wallSec: number
  ageSec: number
  model?: string
  intent?: string
  tokensIn: number
  tokensOut: number
  tokensCached: number
}

export function loadSubagents(
  isAlive: (pid: number) => boolean,
  now: () => number,
): SubRow[] {
  const live = listLiveSubagents(isAlive)
  return live.map((r) => {
    const events = tailEvents(r.subagentId)
    const startedEvt = events.find((e) => e.type === 'subagent_started')
    const ts = lastEventTs(r.subagentId)
    const ageMs = ts !== null ? now() - Date.parse(ts) : 0
    let intent: string | undefined
    try {
      const mtimeMs = statSync(jsonlPath(r.subagentId)).mtimeMs
      intent = getIntent(r.subagentId, mtimeMs) ?? undefined
    } catch {
      intent = undefined
    }
    let tokensIn = 0, tokensOut = 0, tokensCached = 0
    for (const u of readAllUsageEvents(r.subagentId)) {
      tokensIn += u.inputTokens ?? 0
      tokensOut += u.outputTokens ?? 0
      tokensCached += u.cachedTokens ?? 0
    }
    return {
      ...r,
      phase: classifyPhase(events),
      wallSec: Math.max(0, Math.floor((now() - r.startedAt) / 1000)),
      ageSec: Math.max(0, Math.floor(ageMs / 1000)),
      ...(startedEvt?.type === 'subagent_started' && startedEvt.model ? { model: startedEvt.model } : {}),
      intent,
      tokensIn,
      tokensOut,
      tokensCached,
    }
  })
}

export function useSubagents(): SubRow[] {
  const [rows, setRows] = useState<SubRow[]>(() => loadSubagents(defaultIsAlive, Date.now))
  useEffect(() => {
    const refresh = (): void => setRows(loadSubagents(defaultIsAlive, Date.now))
    const tick = setInterval(refresh, 1000)
    let watcher: ReturnType<typeof watch> | null = null
    try {
      watcher = watch(jsonlDir(), { persistent: false }, refresh)
    } catch {
      /* dir absent */
    }
    return () => {
      clearInterval(tick)
      try {
        watcher?.close()
      } catch {
        /* ignore */
      }
    }
  }, [])
  return rows
}
