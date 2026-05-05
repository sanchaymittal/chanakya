import React, { useState, useEffect } from 'react'
import { Box, Text } from 'ink'
import { getGlobalEventsSince } from '../../memory/sqlite'
import type { EventRow } from '../../memory/sqlite'

export function DecisionPanel() {
  const [decisions, setDecisions] = useState<EventRow[]>([])
  const [lastId, setLastId] = useState(0)

  useEffect(() => {
    // Initial fetch to get current state (last 5 decisions)
    const initial = getGlobalEventsSince(0, ['task:decision'])
    const last5 = initial.slice(-5)
    setDecisions(last5)
    if (initial.length > 0) {
      setLastId(initial[initial.length - 1]!.id)
    }

    const timer = setInterval(() => {
      try {
        const next = getGlobalEventsSince(lastId, ['task:decision'])
        if (next.length > 0) {
          setDecisions(prev => {
            const combined = [...prev, ...next]
            return combined.slice(-5) // Keep last 5 for display
          })
          setLastId(next[next.length - 1]!.id)
        }
      } catch (err) {
        // Silently back off on DB lock or busy
      }
    }, 1000)

    return () => clearInterval(timer)
  }, [lastId])

  if (decisions.length === 0) {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="dim" paddingX={1} marginBottom={1}>
        <Text bold>Live Decisions</Text>
        <Text dimColor>  (waiting for events...)</Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginBottom={1}>
      <Text bold color="cyan">Live Decisions</Text>
      {decisions.map(d => {
        let p: any = {}
        try { p = JSON.parse(d.payload) } catch { /* ignore */ }
        const agent = p.agent || '?'
        const model = p.model || '?'
        const effort = p.effort || '?'
        const source = p.source ? ` (${p.source})` : ''
        
        return (
          <Box key={d.id}>
            <Text dimColor>{d.run_id.slice(0, 8)} </Text>
            <Text color="yellow">{agent} </Text>
            <Text color="white">{model} </Text>
            <Text dimColor>[{effort}]{source}</Text>
          </Box>
        )
      })}
    </Box>
  )
}
