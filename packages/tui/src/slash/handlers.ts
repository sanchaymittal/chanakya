import {
  ADAPTERS,
  defaultModelForAdapter,
  isAdapterName,
  isModelForAdapter,
  listModelsForAdapter,
  type AdapterName,
} from '../daemon/adapters.js'
import type { ParsedSlash } from './parser.js'

export interface HandlerContext {
  setActiveAgent(name: AdapterName): void
  setActiveModel?(adapter: AdapterName, model: string): void
  activeAgent?(): AdapterName | null
  activeModel?(adapter: AdapterName): string | null
  showActive?(): void
  showHistory?(): void
  openAdapterSwitcher?(): void
  openModelSwitcher?(): void
  clearChat?(): void
  dispatch(agent: AdapterName, intent: string): Promise<string>
  cancel(subagentId: string): Promise<{ ok: boolean }>
  quit(): void
  showHelp(): void
  log(msg: string): void
  /** Cancel the currently selected cockpit row. Absent in non-cockpit contexts. */
  cancelSelected?: () => Promise<void>
}

export async function runHandler(p: ParsedSlash, c: HandlerContext): Promise<void> {
  switch (p.name) {
    case 'codingagent': {
      if (p.args.length === 0) { c.log(`adapters: ${ADAPTERS.join(', ')}`); return }
      const name = p.args[0]
      if (!isAdapterName(name)) { c.log(`unknown adapter: ${name}. valid: ${ADAPTERS.join(', ')}`); return }
      c.setActiveAgent(name)
      return
    }
    case 'adapter': {
      if (p.args.length === 0) {
        c.openAdapterSwitcher?.()
        return
      }
      const name = p.args[0]
      if (!isAdapterName(name)) { c.log(`unknown adapter: ${name}. valid: ${ADAPTERS.join(', ')}`); return }
      c.setActiveAgent(name)
      if (defaultModelForAdapter(name) === null) c.openModelSwitcher?.()
      return
    }
    case 'model': {
      if (p.args.length === 0) {
        c.openModelSwitcher?.()
        return
      }
      const adapter = c.activeAgent?.() ?? null
      if (!adapter) { c.log('no active adapter. Use /codingagent <adapter> first.'); return }
      const model = p.args[0]
      if (!isModelForAdapter(adapter, model)) {
        c.log(`unknown model for ${adapter}: ${model}. valid: ${listModelsForAdapter(adapter).map((m) => m.id).join(', ')}`)
        return
      }
      c.setActiveModel?.(adapter, model)
      c.log(`model for ${adapter}: ${model}`)
      return
    }
    case 'active': {
      c.showActive?.()
      return
    }
    case 'history': {
      c.showHistory?.()
      return
    }
    case 'clear': {
      c.clearChat?.()
      return
    }
    case 'help': {
      c.showHelp()
      return
    }
    case 'dispatch': {
      const [agent, ...rest] = p.args
      if (!agent || rest.length === 0) { c.log('usage: /dispatch <agent> <intent>'); return }
      if (!isAdapterName(agent)) { c.log(`unknown adapter: ${agent}`); return }
      const intent = rest.join(' ')
      const id = await c.dispatch(agent, intent)
      c.log(`dispatched ${id}`)
      return
    }
    case 'cancel': {
      if (p.args[0] === '.') {
        if (c.cancelSelected) {
          await c.cancelSelected()
        } else {
          c.log('no selection to cancel')
        }
        return
      }
      const id = p.args[0]
      if (!id) { c.log('usage: /cancel <subagentId>'); return }
      const r = await c.cancel(id)
      c.log(r.ok ? `cancelled ${id}` : `cancel failed: ${id}`)
      return
    }
    case 'quit': c.quit(); return
    default: c.log(`unknown command: ${p.name}`); return
  }
}
