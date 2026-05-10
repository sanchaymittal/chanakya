import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from '../render/paths.js'
import { isAdapterName, type AdapterName } from '../daemon/adapters.js'

function statePath(): string {
  return path.join(stateDir(), 'cnkcli-state.json')
}

interface State {
  activeAgent: AdapterName | null
}

export function readActiveAgent(): AdapterName | null {
  try {
    const raw = readFileSync(statePath(), 'utf8')
    const parsed = JSON.parse(raw) as State
    if (parsed && typeof parsed === 'object' && typeof parsed.activeAgent === 'string'
        && isAdapterName(parsed.activeAgent)) {
      return parsed.activeAgent
    }
    return null
  } catch {
    return null
  }
}

export function writeActiveAgent(name: AdapterName): void {
  if (!isAdapterName(name)) throw new Error(`unknown adapter: ${name}`)
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  writeFileSync(statePath(), JSON.stringify({ activeAgent: name }) + '\n')
}
