export interface SlashSuggestion {
  name: string
  usage: string
  description: string
}

export const SLASH_SUGGESTIONS: SlashSuggestion[] = [
  { name: 'adapter', usage: '/adapter', description: 'Switch active adapter' },
  { name: 'model', usage: '/model', description: 'Switch model for current adapter' },
  { name: 'history', usage: '/history', description: 'Open history selector' },
  { name: 'active', usage: '/active', description: 'Open active session selector' },
  { name: 'help', usage: '/help', description: 'Show available commands' },
  { name: 'clear', usage: '/clear', description: 'Clear chat view' },
]

export function getSlashSuggestionState(input: string): { query: string | null; suggestions: SlashSuggestion[] } {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith('/')) return { query: null, suggestions: [] }

  const body = trimmed.slice(1)
  const token = body.split(/\s+/, 1)[0] ?? ''
  const prefix = token.toLowerCase()

  if (prefix.length === 0) return { query: '', suggestions: SLASH_SUGGESTIONS }

  return {
    query: prefix,
    suggestions: SLASH_SUGGESTIONS.filter((suggestion) => suggestion.name.startsWith(prefix)),
  }
}

export function getSlashSuggestions(input: string): SlashSuggestion[] {
  return getSlashSuggestionState(input).suggestions
}
