import React from 'react'
import { theme } from './theme.js'
import { fit, measurePaletteWidth } from './palette-utils.js'
import type { SlashSuggestion } from '../slash/suggestions.js'

export interface SlashMenuProps {
  suggestions: SlashSuggestion[]
  selectedIndex: number
}

export function SlashMenu({ suggestions, selectedIndex }: SlashMenuProps): React.ReactNode {
  if (suggestions.length === 0) return null

  const maxVisible = 7
  const windowSize = Math.min(maxVisible, suggestions.length)
  const windowStart = Math.max(0, Math.min(selectedIndex - windowSize + 1, suggestions.length - windowSize))
  const visibleSuggestions = suggestions.slice(windowStart, windowStart + windowSize)
  const commandColWidth = Math.min(
    16,
    Math.max(...suggestions.map((suggestion) => suggestion.name.length + 1)),
  )
  const rows = visibleSuggestions.map((suggestion) => {
    const command = `/${suggestion.name}`
    return `${command.padEnd(commandColWidth)}  ${suggestion.description}`
  })
  const paletteWidth = measurePaletteWidth(rows, 28, 68)

  return (
    <box flexDirection="column" alignItems="flex-start" width={paletteWidth} backgroundColor={theme.surfaceAlt}>
      {windowStart > 0 ? (
        <text fg={theme.dim}>{'⋮'}</text>
      ) : null}
      {visibleSuggestions.map((suggestion, index) => {
        const globalIndex = windowStart + index
        const selected = globalIndex === selectedIndex
        const rowBg = selected ? theme.selection : theme.surfaceAlt
        const command = `/${suggestion.name}`
        const cursor = selected ? '●' : '○'
        return (
          <box
            key={suggestion.name}
            flexDirection="row"
            width={paletteWidth}
            backgroundColor={rowBg}
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={theme.fg}>
              <strong>{`${cursor} ${fit(command, commandColWidth)}`}</strong>
            </text>
            <text fg={selected ? theme.fg : theme.dim}>
              {`  ${fit(suggestion.description, Math.max(0, paletteWidth - commandColWidth - 5))}`}
            </text>
          </box>
        )
      })}
      {windowStart + windowSize < suggestions.length ? (
        <text fg={theme.dim}>{'⋮'}</text>
      ) : null}
    </box>
  )
}
