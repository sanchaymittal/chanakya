import React, { useState } from 'react'
import { useKeyboard } from '@opentui/react'
import { ADAPTER_NAMES, listModelsForAdapter, type AdapterName } from '../daemon/adapters.js'
import { theme } from './theme.js'

export interface AgentPickerProps {
  selected: AdapterName | null
  onSelect: (name: AdapterName) => void
  onCancel: () => void
}

export function AgentPicker({ selected, onSelect, onCancel }: AgentPickerProps): React.ReactNode {
  const initialIdx = selected ? Math.max(0, ADAPTER_NAMES.indexOf(selected)) : 0
  const [idx, setIdx] = useState(initialIdx)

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
    <box flexDirection="column" padding={1}>
      <text fg={theme.accent}>ADAPTER</text>
      {ADAPTER_NAMES.map((name, i) => {
        const isHighlighted = i === idx
        const isActive = name === selected
        const cursor = isHighlighted ? '●' : '○'
        const state = isActive ? 'current' : listModelsForAdapter(name).length > 0 ? 'available' : 'unavailable'
        const count = listModelsForAdapter(name).length
        return (
          <text key={name}>{`${cursor} ${name.padEnd(14)} ${state}${count > 0 ? ` (${count})` : ''}`}</text>
        )
      })}
    </box>
  )
}
