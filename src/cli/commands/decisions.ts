import { Command } from 'commander'
import { loadDecisions, saveDecisions } from '../../agents/decision-cache'

export function registerDecisions(program: Command) {
  const dec = program.command('decisions')
  dec.command('list').action(async () => {
    const c = await loadDecisions()
    process.stdout.write(JSON.stringify(c, null, 2) + '\n')
  })
  dec.command('clear').action(async () => { await saveDecisions({}) })
}
