import React, { useRef, useState } from 'react'
import { useKeyboard, useTerminalDimensions } from '@opentui/react'
import { theme } from './theme.js'
import { SlashSuggestions } from './SlashSuggestions.js'
import { slashSuggestions } from '../slash/commands.js'

export interface ComposerProps {
  activeAgent: string | null
  activeModel?: string | null
  history: string[]
  onSubmit: (text: string) => void | Promise<void>
  onPanelEnter?: () => void
  onBufferChange?: (text: string) => void
  resetToken?: number
  disabled: boolean
  blockedSequenceRef?: React.MutableRefObject<string | null>
}

/**
 * Bottom-anchored input. Buffer mirrored to a useRef so paste-batch and
 * Enter handler read the up-to-date value without React reconciliation
 * race (pattern from PR #411 cnkcli Prompt.tsx).
 *
 * KeyEvent shape (from @opentui/core/lib/KeyHandler.d.ts):
 *   { name: string, ctrl: boolean, meta: boolean, shift: boolean,
 *     option: boolean, sequence: string, ... }
 */
export function Composer({
  activeAgent,
  activeModel = null,
  history,
  onSubmit,
  onPanelEnter,
  onBufferChange,
  resetToken = 0,
  disabled,
  blockedSequenceRef,
}: ComposerProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const [buf, setBuf] = useState('')
  const bufRef = useRef('')
  const [histIdx, setHistIdx] = useState<number | null>(null)

  const writeBuf = (next: string): void => {
    bufRef.current = next
    setBuf(next)
    onBufferChange?.(next)
  }

  React.useEffect(() => {
    writeBuf('')
    setHistIdx(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetToken])

  useKeyboard((key) => {
    if (disabled) return
    if (blockedSequenceRef?.current && (key.sequence === blockedSequenceRef.current || key.name === blockedSequenceRef.current)) {
      blockedSequenceRef.current = null
      return
    }

    if (key.name === 'return' && !key.meta) {
      const text = bufRef.current.trim()
      if (text.length === 0) return
      writeBuf('')
      setHistIdx(null)
      void onSubmit(text)
      return
    }

    if (key.name === 'return' && key.meta) {
      // Alt+Enter — insert newline rather than submit.
      writeBuf(bufRef.current + '\n')
      return
    }

    if (key.name === 'up') {
      if (history.length === 0) return
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1)
      setHistIdx(next)
      writeBuf(history[next] ?? '')
      return
    }

    if (key.name === 'down') {
      if (histIdx === null) {
        onPanelEnter?.()
        return
      }
      const next = histIdx + 1
      if (next >= history.length) {
        setHistIdx(null)
        writeBuf('')
      } else {
        setHistIdx(next)
        writeBuf(history[next] ?? '')
      }
      return
    }

    if (key.name === 'backspace') {
      writeBuf(bufRef.current.slice(0, -1))
      return
    }

    if (key.sequence && key.sequence.length === 1 && !key.ctrl && !key.meta) {
      writeBuf(bufRef.current + key.sequence)
    }
  })

  const cursor = disabled ? '' : '█'
  const textColor = disabled ? theme.dim : theme.fg
  const agentTextColor = disabled ? theme.dim : theme.accent
  const suggestions = disabled ? [] : slashSuggestions(buf)
  return (
    <box flexDirection="column" width={width} backgroundColor={theme.muted} padding={1}>
      {suggestions.length > 0 ? (
        <SlashSuggestions suggestions={suggestions} width={width} />
      ) : null}
      {activeAgent ? (
        <text fg={agentTextColor}>{`@${activeAgent}${activeModel ? `/${activeModel}` : ''}`}</text>
      ) : null}
      <text fg={textColor}>{`> ${buf}${cursor}`}</text>
    </box>
  )
}
