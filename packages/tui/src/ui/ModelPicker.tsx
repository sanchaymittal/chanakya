import React, { useState } from 'react'
import { useKeyboard } from '@opentui/react'
import { listModelsForAdapter, type AdapterName } from '../daemon/adapters.js'
import { theme } from './theme.js'

export interface ModelPickerProps {
  adapter: AdapterName
  selectedModel: string | null
  onSelect: (model: string) => void
  onCancel: () => void
}

export function ModelPicker({
  adapter,
  selectedModel,
  onSelect,
  onCancel,
}: ModelPickerProps): React.ReactNode {
  const models = listModelsForAdapter(adapter)
  const initialIdx = selectedModel
    ? Math.max(0, models.findIndex((model) => model.id === selectedModel))
    : 0
  const [idx, setIdx] = useState(initialIdx)

  useKeyboard((key) => {
    if (key.name === 'escape') {
      onCancel()
      return
    }
    if (key.name === 'return') {
      const selected = models[idx]
      if (selected) onSelect(selected.id)
      return
    }
    if (key.name === 'up' || key.sequence === 'k') {
      setIdx((i) => Math.max(0, i - 1))
      return
    }
    if (key.name === 'down' || key.sequence === 'j') {
      setIdx((i) => Math.min(models.length - 1, i + 1))
    }
  })

  return (
    <box flexDirection="column" padding={1}>
      <text fg={theme.accent}>{`MODEL — ${adapter}`}</text>
      {models.length === 0 ? <text fg={theme.err}>no models available for this adapter</text> : null}
      {models.map((model, i) => {
        const isHighlighted = i === idx
        const isActive = model.id === selectedModel
        const cursor = isHighlighted ? '●' : '○'
        const state = isActive ? 'current' : 'available'
        return (
          <text key={model.id}>{`${cursor} ${model.id.padEnd(24)} ${state}${model.autoSelect === false ? ' manual' : ''}`}</text>
        )
      })}
    </box>
  )
}
