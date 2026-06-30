import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { homeCnk } from '@sanchaymittal/cnk-runtime'
import type { BenchRow, RoutingTable } from './types.js'

export type BenchOutputOptions = {
  rows: BenchRow[]
  routingTable: RoutingTable
  out?: string
  outDir?: string
}

export type BenchOutputPaths = {
  rowsPath?: string
  routingTablePath: string
}

export function defaultRoutingTablePath(): string {
  return path.join(homeCnk(), 'bench', 'routing-table.json')
}

export function writeBenchOutputs(options: BenchOutputOptions): BenchOutputPaths {
  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true })
    const rowsPath = path.join(options.outDir, 'rows.jsonl')
    const routingTablePath = path.join(options.outDir, 'routing-table.json')
    writeFileSync(rowsPath, options.rows.map((row) => JSON.stringify(row)).join('\n') + (options.rows.length > 0 ? '\n' : ''))
    writeFileSync(routingTablePath, `${JSON.stringify(options.routingTable, null, 2)}\n`)
    return { rowsPath, routingTablePath }
  }

  if (!options.out) {
    throw new Error('writeBenchOutputs requires out or outDir')
  }

  mkdirSync(path.dirname(options.out), { recursive: true })
  writeFileSync(options.out, `${JSON.stringify(options.routingTable, null, 2)}\n`)
  return { routingTablePath: options.out }
}
