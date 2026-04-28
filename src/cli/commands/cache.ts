import { Command } from 'commander'
import { bumpStateVersion, type VersionScope } from '../../agents/decision-cache'

export function registerCache(program: Command): void {
  const cache = program.command('cache').description('Manage decision cache')

  cache
    .command('invalidate')
    .description('Invalidate the decision cache by bumping the state-version counter')
    .option(
      '--scope <agent:model>',
      'Scope to invalidate (format: agent:model, e.g. gemini:gemini-flash). ' +
        'Recorded for telemetry; invalidation is always global.',
    )
    .action(async (opts: { scope?: string }) => {
      let scope: VersionScope | undefined
      if (opts.scope) {
        const colonIdx = opts.scope.indexOf(':')
        if (colonIdx === -1) {
          console.error(`Error: --scope must be in "agent:model" format, got: ${opts.scope}`)
          process.exit(1)
        }
        scope = {
          agent: opts.scope.slice(0, colonIdx),
          model: opts.scope.slice(colonIdx + 1),
        }
      }

      const newVersion = await bumpStateVersion(scope)
      const scopeLabel = scope ? ` (scope: ${opts.scope})` : ''
      console.log(`Decision cache invalidated${scopeLabel}. State version is now ${newVersion}.`)
    })
}
