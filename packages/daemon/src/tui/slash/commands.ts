export interface SlashCommandDefinition {
  name: string
  summary: string
  usage: string
  aliases?: readonly string[]
}

export const SLASH_COMMANDS: readonly SlashCommandDefinition[] = [
  { name: 'adapter', summary: 'open adapter switcher', usage: '/adapter [name]', aliases: ['a'] },
  { name: 'model', summary: 'open model switcher', usage: '/model [name]', aliases: ['m'] },
  { name: 'cockpit', summary: 'switch to cockpit view', usage: '/cockpit' },
  { name: 'chat', summary: 'switch to chat view', usage: '/chat' },
  { name: 'codingagent', summary: 'set active agent', usage: '/codingagent <name>' },
  { name: 'dispatch', summary: 'dispatch an agent task', usage: '/dispatch <agent> <intent>' },
  { name: 'cancel', summary: 'cancel a run', usage: '/cancel <subagentId|.>' },
  { name: 'help', summary: 'open help', usage: '/help' },
  { name: 'quit', summary: 'quit cnk', usage: '/quit' },
]

function matchesPrefix(command: SlashCommandDefinition, prefix: string): boolean {
  if (command.name.startsWith(prefix)) return true
  return command.aliases?.some((alias) => alias.startsWith(prefix)) ?? false
}

export function slashSuggestions(input: string, max = 9): SlashCommandDefinition[] {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith('/')) return []
  const fragment = trimmed.slice(1).split(/\s+/)[0].toLowerCase()
  const list = fragment.length === 0
    ? [...SLASH_COMMANDS]
    : SLASH_COMMANDS.filter((command) => matchesPrefix(command, fragment))
  return list.slice(0, max)
}
