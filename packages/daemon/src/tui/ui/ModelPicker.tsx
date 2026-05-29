import React, { useState } from 'react'
import { useKeyboard, useTerminalDimensions } from '@opentui/react'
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
  const { height } = useTerminalDimensions()
  const models = listModelsForAdapter(adapter)
  const initialIdx = selectedModel
    ? Math.max(0, models.findIndex((model) => model.id === selectedModel))
    : 0
  const [idx, setIdx] = useState(initialIdx)
  const availableRows = Math.max(5, height - 11)
  const visibleCount = Math.max(3, Math.min(models.length, availableRows - 1))
  const windowStart = Math.min(
    Math.max(0, idx - Math.floor(visibleCount / 2)),
    Math.max(0, models.length - visibleCount),
  )
  const visibleModels = models.slice(windowStart, windowStart + visibleCount)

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
    <box flexDirection="column">
      <text fg={theme.accent}>{models.length > 0
        ? `MODEL — ${adapter} ${windowStart + 1}-${windowStart + visibleModels.length}/${models.length}`
        : `MODEL — ${adapter}`}</text>
      {models.length === 0 ? <text fg={theme.err}>no models available for this adapter</text> : null}
      {visibleModels.map((model, offset) => {
        const absoluteIdx = windowStart + offset
        const isHighlighted = absoluteIdx === idx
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
