import { ADAPTERS, isAdapterName, type AdapterName } from '../daemon/adapters.js'
import type { ParsedSlash } from './parser.js'

export interface HandlerContext {
  setActiveAgent(name: AdapterName): void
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
    case 'help': c.showHelp(); return
    case 'quit': c.quit(); return
    default: c.log(`unknown command: ${p.name}`); return
  }
}
