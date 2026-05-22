import React from 'react'
import { theme } from './theme.js'
import type { SlashCommandDefinition } from '../slash/commands.js'

export interface SlashSuggestionsProps {
  suggestions: readonly SlashCommandDefinition[]
  width?: number
}

export function SlashSuggestions({ suggestions, width }: SlashSuggestionsProps): React.ReactNode {
  if (suggestions.length === 0) return null

  return (
    <box flexDirection="column" width={width} paddingLeft={1} paddingRight={1} paddingTop={0} paddingBottom={0}>
      <text fg={theme.dim}>{'slash suggestions'}</text>
      {suggestions.map((command) => (
        <box key={command.name} flexDirection="column">
          <text fg={theme.fg}>{`/${command.name} · ${command.summary}`}</text>
          <text fg={theme.dim}>{command.usage}</text>
        </box>
      ))}
    </box>
  )
}
