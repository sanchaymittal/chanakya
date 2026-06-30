import { TASK_CLASSES, type BenchRow, type RouteEntry, type RoutingTable, type TaskClass } from './types.js'

const EPSILON = 1e-9

type Cell = {
  adapter: string
  effort: string
  rows: BenchRow[]
  rankCost: number
  entry: RouteEntry
}

export function costProxy(row: BenchRow): number {
  if (row.billing === 'subscription') return row.burn.wallMs / 60_000
  if (row.billing === 'api') return row.burn.costActualUsd
  return row.burn.costActualUsd > 0 ? row.burn.costActualUsd : row.burn.wallMs / 60_000
}

export function scoreRow(row: BenchRow): number {
  return row.solved ? 1 / Math.max(costProxy(row), EPSILON) : 0
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

function emptyByClass(): Record<TaskClass, RouteEntry[]> {
  const byClass = {} as Record<TaskClass, RouteEntry[]>
  for (const taskClass of TASK_CLASSES) {
    byClass[taskClass] = []
  }
  return byClass
}

function cellKey(row: BenchRow): string {
  return `${row.adapter}\u0000${row.effort}`
}

function buildCell(adapter: string, effort: string, rows: BenchRow[]): Cell {
  const solvedCount = rows.filter((row) => row.solved).length
  const first = rows[0]
  // Bench cells represent one adapter+effort route. Use the max ceiling seen in
  // that cell so reruns keep the best declared route fidelity for that adapter.
  const ceiling = Math.max(...rows.map((row) => row.ceiling))
  const entry: RouteEntry = {
    adapter,
    effort,
    solveRate: solvedCount / rows.length,
    medianWallMs: median(rows.map((row) => row.burn.wallMs)),
    ceiling,
    billing: first?.billing ?? 'api',
    n: rows.length,
  }
  return {
    adapter,
    effort,
    rows,
    rankCost: median(rows.map((row) => costProxy(row))),
    entry,
  }
}

export function aggregateRoutingTable(rows: BenchRow[], now: Date): RoutingTable {
  const cellsByClass = new Map<TaskClass, Map<string, BenchRow[]>>()
  for (const row of rows) {
    const byCell = cellsByClass.get(row.class) ?? new Map<string, BenchRow[]>()
    const key = cellKey(row)
    const cellRows = byCell.get(key) ?? []
    cellRows.push(row)
    byCell.set(key, cellRows)
    cellsByClass.set(row.class, byCell)
  }

  const byClass = emptyByClass()
  for (const taskClass of TASK_CLASSES) {
    const byCell = cellsByClass.get(taskClass)
    if (!byCell) continue

    const cells: Cell[] = []
    for (const [key, cellRows] of byCell.entries()) {
      const [adapter, effort] = key.split('\u0000')
      cells.push(buildCell(adapter ?? '', effort ?? '', cellRows))
    }

    cells.sort((a, b) => {
      const solveDelta = b.entry.solveRate - a.entry.solveRate
      if (solveDelta !== 0) return solveDelta
      const costDelta = a.rankCost - b.rankCost
      if (costDelta !== 0) return costDelta
      const ceilingDelta = b.entry.ceiling - a.entry.ceiling
      if (ceilingDelta !== 0) return ceilingDelta
      const adapterDelta = a.adapter.localeCompare(b.adapter)
      if (adapterDelta !== 0) return adapterDelta
      return a.effort.localeCompare(b.effort)
    })

    byClass[taskClass] = cells.map((cell) => cell.entry)
  }

  return {
    generatedAt: now.toISOString(),
    byClass,
  }
}
