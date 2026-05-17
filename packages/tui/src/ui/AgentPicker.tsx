import React, { useState } from 'react'
import { useKeyboard } from '@opentui/react'
import { ADAPTER_NAMES, listModelsForAdapter, type AdapterName } from '../daemon/adapters.js'
import { fit, measurePaletteWidth } from './palette-utils.js'
import { theme } from './theme.js'

export interface AgentPickerProps {
  selected: AdapterName | null
  onSelect: (name: AdapterName) => void
  onCancel: () => void
}

export function AgentPicker({ selected, onSelect, onCancel }: AgentPickerProps): React.ReactNode {
  const initialIdx = selected ? Math.max(0, ADAPTER_NAMES.indexOf(selected)) : 0
  const [idx, setIdx] = useState(initialIdx)
  const rows = ADAPTER_NAMES.map((name) => {
    const count = listModelsForAdapter(name).length
    const state = name === selected ? 'current' : count > 0 ? 'available' : 'unavailable'
    return `${name} ${state}${count > 0 ? ` (${count})` : ''}`
  })
  const paletteWidth = measurePaletteWidth(['ADAPTER', ...rows.map((row) => `● ${row}`)], 24, 48)

  useKeyboard((key) => {
    if (key.name === 'escape') {
      onCancel()
      return
    }
    if (key.name === 'return') {
      onSelect(ADAPTER_NAMES[idx])
      return
    }
    if (key.name === 'up' || key.sequence === 'k') {
      setIdx((i) => Math.max(0, i - 1))
      return
    }
    if (key.name === 'down' || key.sequence === 'j') {
      setIdx((i) => Math.min(ADAPTER_NAMES.length - 1, i + 1))
    }
  })

  return (
    <box flexDirection="column" alignItems="flex-start" width={paletteWidth} backgroundColor={theme.surface}>
      <text fg={theme.fg}><strong>ADAPTER</strong></text>
      {ADAPTER_NAMES.map((name, i) => {
        const isHighlighted = i === idx
        const isActive = name === selected
        const cursor = isHighlighted ? '●' : '○'
        const state = isActive ? 'current' : listModelsForAdapter(name).length > 0 ? 'available' : 'unavailable'
        const count = listModelsForAdapter(name).length
        const rowBg = isHighlighted ? theme.selection : theme.surfaceAlt
        return (
          <box
            key={name}
            flexDirection="row"
            width={paletteWidth}
            backgroundColor={rowBg}
            paddingLeft={1}
            paddingRight={1}
          >
            <text fg={theme.fg}><strong>{`${cursor} ${fit(name, 14)}`}</strong></text>
            <text fg={isHighlighted ? theme.fg : theme.dim}>{` ${state}${count > 0 ? ` (${count})` : ''}`}</text>
          </box>
        )
      })}
    </box>
  )
}
