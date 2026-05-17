import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { stateDir } from '../render/paths.js'
import {
  defaultModelForAdapter,
  isAdapterName,
  isModelForAdapter,
  type AdapterName,
} from '../daemon/adapters.js'

function statePath(): string {
  return path.join(stateDir(), 'cnkcli-state.json')
}

interface State {
  activeAgent: AdapterName | null
  selectedModels?: Partial<Record<AdapterName, string>>
}

function readState(): State {
  try {
    const raw = readFileSync(statePath(), 'utf8')
    const parsed = JSON.parse(raw) as State
    return parsed && typeof parsed === 'object' ? parsed : { activeAgent: null }
  } catch {
    return { activeAgent: null }
  }
}

function writeState(state: State): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  writeFileSync(statePath(), JSON.stringify(state) + '\n')
}

export function readActiveAgent(): AdapterName | null {
  const parsed = readState()
  if (typeof parsed.activeAgent === 'string' && isAdapterName(parsed.activeAgent)) {
    return parsed.activeAgent
  }
  return null
}

export function writeActiveAgent(name: AdapterName): void {
  if (!isAdapterName(name)) throw new Error(`unknown adapter: ${name}`)
  const state = readState()
  writeState({ ...state, activeAgent: name })
}

export function readActiveModel(adapter: AdapterName | null): string | null {
  if (!adapter) return null
  const models = readState().selectedModels
  const selected = models?.[adapter]
  if (selected && isModelForAdapter(adapter, selected)) return selected
  return defaultModelForAdapter(adapter) ?? null
}

export function writeActiveModel(adapter: AdapterName, model: string): void {
  if (!isAdapterName(adapter)) throw new Error(`unknown adapter: ${adapter}`)
  if (!isModelForAdapter(adapter, model)) throw new Error(`unknown model for ${adapter}: ${model}`)
  const state = readState()
  writeState({
    ...state,
    selectedModels: {
      ...(state.selectedModels ?? {}),
      [adapter]: model,
    },
  })
}
