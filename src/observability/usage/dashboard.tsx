// Adapted from https://github.com/getagentseal/codeburn (MIT) — see LICENSE-codeburn.md
// Adapted for chanakya run/cascade/sub-agent semantics.

import React, { useState, useEffect } from 'react'
import { Box, Text, useInput, useApp } from 'ink'
import { formatCost, formatTokens, formatDuration } from './format'
import type { ChanakyaRunUsage, AgentAttempt } from './run-aggregator'
import { aggregateByPeriod } from './run-aggregator'
import { DecisionPanel } from './decision-panel'

type Period = 'today' | '7d' | '30d' | 'month' | 'all'
export type { Period }

const PERIODS: Period[] = ['today', '7d', '30d', 'month', 'all']
const PERIOD_LABELS: Record<Period, string> = {
  today: 'Today',
  '7d': '7 Days',
  '30d': '30 Days',
  month: 'Month',
  all: 'All Time',
}

const OUTCOME_ICON: Record<string, string> = {
  task_complete: 'ok ',
  task_failed: 'err',
  salvage_skipped: 'skp',
  idle_killed: 'idl',
  unknown: '...',
}

const STATE_COLOR: Record<string, string> = {
  completed: 'green',
  failed: 'red',
  executing: 'yellow',
  queued: 'cyan',
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  return s.slice(0, max - 1) + '…'
}

// ── AttemptRow ───────────────────────────────────────────────────────────────

function AttemptRow({ attempt }: { attempt: AgentAttempt }) {
  const icon = OUTCOME_ICON[attempt.outcome] ?? '?'
  const cost = attempt.costUSD > 0 ? formatCost(attempt.costUSD) : '$—'
  const dur = formatDuration(attempt.durationMs)
  const outcomeColor = attempt.outcome === 'task_complete' ? 'green'
    : attempt.outcome === 'task_failed' ? 'red'
    : 'yellow'

  return (
    <Box marginLeft={2}>
      <Text dimColor>{'#' + attempt.attemptNumber + ' '}</Text>
      <Text color="cyan">{attempt.agent.padEnd(12) + ' '}</Text>
      <Text color={outcomeColor as 'green' | 'red' | 'yellow'}>[{icon}] </Text>
      <Text color="yellowBright">{cost.padStart(8) + ' '}</Text>
      <Text dimColor>
        {'in:' + formatTokens(attempt.inputTokens) + ' out:' + formatTokens(attempt.outputTokens) + ' cached:' + formatTokens(attempt.cachedTokens) + ' '}
      </Text>
      <Text dimColor>{dur.padStart(8) + ' '}</Text>
      <Text dimColor>{'tools:' + attempt.toolCallCount}</Text>
    </Box>
  )
}

// ── RunDetail ────────────────────────────────────────────────────────────────

function RunDetail({ run, onBack }: { run: ChanakyaRunUsage; onBack: () => void }) {
  useInput((input, key) => {
    if (key.escape || input === 'q' || input === 'b') onBack()
  })

  const dur = run.endedAt
    ? formatDuration(new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime())
    : '...'
  const stateColor = (STATE_COLOR[run.state] ?? 'white') as 'green' | 'red' | 'yellow' | 'cyan' | 'white'

  return (
    <Box flexDirection="column" paddingLeft={1} paddingTop={1}>
      <Box marginBottom={1}>
        <Text bold>Run: </Text>
        <Text color="cyan">{run.runId.slice(0, 12)}</Text>
        <Text dimColor> | </Text>
        <Text color={stateColor}>{run.state}</Text>
        <Text dimColor> | </Text>
        <Text>{truncate(run.intent, 60)}</Text>
      </Box>
      <Box marginBottom={1}>
        <Text dimColor>Total cost: </Text>
        <Text color="yellowBright" bold>{formatCost(run.totalCostUSD)}</Text>
        <Text dimColor>{' | in:' + formatTokens(run.totalInputTokens) + ' out:' + formatTokens(run.totalOutputTokens) + ' cached:' + formatTokens(run.totalCachedTokens)}</Text>
        <Text dimColor>{' | duration:' + dur}</Text>
        <Text dimColor>{' | attempts:' + run.attempts.length}</Text>
      </Box>
      <Box flexDirection="column" marginBottom={1}>
        <Text bold dimColor>Cascade Attempts:</Text>
        {run.attempts.length === 0 ? (
          <Text dimColor>  (no agent attempts recorded)</Text>
        ) : (
          run.attempts.map(a => <AttemptRow key={a.attemptNumber} attempt={a} />)
        )}
      </Box>
      <Text dimColor>[esc/q/b] back</Text>
    </Box>
  )
}

// ── RunRow ───────────────────────────────────────────────────────────────────

function RunRow({ run, selected }: { run: ChanakyaRunUsage; selected: boolean }) {
  const stateColor = (STATE_COLOR[run.state] ?? 'white') as 'green' | 'red' | 'yellow' | 'cyan' | 'white'
  const cost = formatCost(run.totalCostUSD)
  const date = run.startedAt.slice(0, 10)
  const dur = run.endedAt
    ? formatDuration(new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime())
    : '...'
  const intent = truncate(run.intent, 48)

  return (
    <Box>
      <Text>{selected ? '> ' : '  '}</Text>
      <Text color="cyan">{run.runId.slice(0, 8) + ' '}</Text>
      <Text dimColor>{date + ' '}</Text>
      <Text color={stateColor}>{run.state.padEnd(10) + ' '}</Text>
      <Text color="yellowBright">{cost.padStart(8) + ' '}</Text>
      <Text dimColor>{'att:' + run.attempts.length + ' '}</Text>
      <Text dimColor>{dur.padStart(7) + ' '}</Text>
      <Text>{intent}</Text>
    </Box>
  )
}

// ── PeriodBar ────────────────────────────────────────────────────────────────

function PeriodBar({ period, onChange }: { period: Period; onChange: (p: Period) => void }) {
  useInput((input) => {
    const idx = PERIODS.indexOf(period)
    if (input === 'p' || input === '[') {
      onChange(PERIODS[Math.max(0, idx - 1)] as Period)
    } else if (input === 'n' || input === ']') {
      onChange(PERIODS[Math.min(PERIODS.length - 1, idx + 1)] as Period)
    }
  })

  return (
    <Box marginBottom={1}>
      <Text dimColor>Period: </Text>
      {PERIODS.map(p => (
        <Text key={p} color={p === period ? 'yellowBright' : undefined} bold={p === period}>
          {'[' + PERIOD_LABELS[p] + '] '}
        </Text>
      ))}
      <Text dimColor>  [p/[] prev  n/]] next</Text>
    </Box>
  )
}

// ── Dashboard ────────────────────────────────────────────────────────────────

type View = 'list' | 'detail'

export interface DashboardProps {
  defaultPeriod?: Period
  live?: boolean
}

export function Dashboard({ defaultPeriod, live }: DashboardProps) {
  const { exit } = useApp()
  const [period, setPeriod] = useState<Period>(defaultPeriod ?? '7d')
  const [runs, setRuns] = useState<ChanakyaRunUsage[]>([])
  const [loading, setLoading] = useState(true)
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [view, setView] = useState<View>('list')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    aggregateByPeriod(period)
      .then(r => {
        setRuns(r)
        setSelectedIdx(0)
        setLoading(false)
      })
      .catch(err => {
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
  }, [period])

  useInput((input, key) => {
    if (view !== 'list') return

    if (input === 'q' || key.escape) {
      exit()
      return
    }

    if (key.upArrow || input === 'k') {
      setSelectedIdx(i => Math.max(0, i - 1))
    } else if (key.downArrow || input === 'j') {
      setSelectedIdx(i => Math.min(runs.length - 1, i + 1))
    } else if (key.return || input === 'l') {
      if (runs.length > 0) setView('detail')
    }
  })

  if (view === 'detail' && runs[selectedIdx]) {
    return (
      <RunDetail
        run={runs[selectedIdx]!}
        onBack={() => setView('list')}
      />
    )
  }

  const totalCost = runs.reduce((s, r) => s + r.totalCostUSD, 0)

  return (
    <Box flexDirection="column" paddingLeft={1} paddingTop={1}>
      <Box marginBottom={1}>
        <Text bold color="cyan">chanakya usage</Text>
        <Text dimColor> — multi-agent observability</Text>
      </Box>

      {live && <DecisionPanel />}

      <PeriodBar period={period} onChange={setPeriod} />

      {loading ? (
        <Text color="yellow">Loading...</Text>
      ) : error ? (
        <Text color="red">{'Error: ' + error}</Text>
      ) : (
        <Box flexDirection="column">
          <Box marginBottom={1}>
            <Text dimColor>{'Runs: '}</Text>
            <Text bold>{String(runs.length) + '  '}</Text>
            <Text dimColor>{'Total cost: '}</Text>
            <Text color="yellowBright" bold>{formatCost(totalCost)}</Text>
          </Box>

          <Box flexDirection="column">
            <Box marginBottom={0}>
              <Text dimColor>{'    id       date        state      cost    att    dur  intent'}</Text>
            </Box>
            {runs.length === 0 ? (
              <Text dimColor>No runs found for this period. Try a wider period or run `chanakya run "your intent"`.</Text>
            ) : (
              runs.map((run, i) => (
                <RunRow key={run.runId} run={run} selected={i === selectedIdx} />
              ))
            )}
          </Box>

          <Box marginTop={1}>
            <Text dimColor>[j/↓] down  [k/↑] up  [enter/l] detail  [p/[] period←  [n/]] period→  [q] quit</Text>
          </Box>
        </Box>
      )}
    </Box>
  )
}
