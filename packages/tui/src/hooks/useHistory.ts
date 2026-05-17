import { useEffect, useState } from 'react'
import { watch } from 'node:fs'
import { DEFAULT_HISTORY_LIMIT, listHistorySubagents } from '../render/history.js'
import { jsonlDir } from '../render/paths.js'
import type { HistoryRow } from '../render/types.js'

export function useHistory(limit = DEFAULT_HISTORY_LIMIT): HistoryRow[] {
  const [rows, setRows] = useState<HistoryRow[]>(() => listHistorySubagents(limit))
  useEffect(() => {
    const refresh = (): void => setRows(listHistorySubagents(limit))
    const tick = setInterval(refresh, 5000)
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
  }, [limit])
  return rows
}
