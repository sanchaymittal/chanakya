import React, { useEffect, useRef, useState } from 'react'
import { useKeyboard, useTerminalDimensions } from '@opentui/react'
import { getSlashSuggestionState } from '../slash/suggestions.js'
import { SlashMenu } from './SlashMenu.js'
import { theme } from './theme.js'

export interface ComposerProps {
  activeAgent: string | null
  activeModel?: string | null
  history: string[]
  onSubmit: (text: string) => void | Promise<void>
  onPanelEnter?: () => void
  onBufferChange?: (text: string) => void
  onSlashSuggestionsChange?: (open: boolean) => void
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
  onSlashSuggestionsChange,
  resetToken = 0,
  disabled,
  blockedSequenceRef,
}: ComposerProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  const [buf, setBuf] = useState('')
  const bufRef = useRef('')
  const [histIdx, setHistIdx] = useState<number | null>(null)
  const [suppressedSlashQuery, setSuppressedSlashQuery] = useState<string | null>(null)
  const suppressedSlashQueryRef = useRef<string | null>(null)
  const [slashIdx, setSlashIdx] = useState(0)
  const slashState = getSlashSuggestionState(buf)
  const slashOpen = slashState.query !== null
    && slashState.query !== suppressedSlashQuery
    && slashState.suggestions.length > 0
  const slashSuggestions = slashOpen ? slashState.suggestions : []

  const writeBuf = (next: string): void => {
    bufRef.current = next
    setBuf(next)
    onBufferChange?.(next)
  }

  const suppressSlashSuggestions = (query: string | null): void => {
    suppressedSlashQueryRef.current = query
    setSuppressedSlashQuery(query)
  }

  React.useEffect(() => {
    writeBuf('')
    setHistIdx(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetToken])

  useEffect(() => {
    if (!slashOpen) {
      setSlashIdx(0)
      onSlashSuggestionsChange?.(false)
      return
    }
    setSlashIdx((idx) => Math.max(0, Math.min(idx, slashSuggestions.length - 1)))
    onSlashSuggestionsChange?.(true)
  }, [onSlashSuggestionsChange, slashOpen, slashSuggestions.length])

  useKeyboard((key) => {
    if (disabled) return
    if (blockedSequenceRef?.current && (key.sequence === blockedSequenceRef.current || key.name === blockedSequenceRef.current)) {
      blockedSequenceRef.current = null
      return
    }

    const liveSlashState = getSlashSuggestionState(bufRef.current)
    const liveSlashOpen = liveSlashState.query !== null
      && liveSlashState.query !== suppressedSlashQueryRef.current
      && liveSlashState.suggestions.length > 0

    if (liveSlashOpen) {
      if (
        key.name === 'escape'
        || key.name === 'esc'
        || key.sequence === '\x1B'
        || key.sequence === '\x1b'
        || key.raw === '\x1B'
        || key.raw === '\x1b'
      ) {
        suppressSlashSuggestions(liveSlashState.query)
        return
      }
      if (key.name === 'up' || key.sequence === 'k') {
        setSlashIdx((idx) => Math.max(0, idx - 1))
        return
      }
      if (key.name === 'down' || key.sequence === 'j') {
        setSlashIdx((idx) => Math.min(slashSuggestions.length - 1, idx + 1))
        return
      }
      if (key.name === 'tab') {
        const selected = liveSlashState.suggestions[Math.min(slashIdx, Math.max(0, liveSlashState.suggestions.length - 1))]
        if (selected) {
          writeBuf(`/${selected.name}`)
        }
        return
      }
      if (key.name === 'return' && !key.meta) {
        const selected = liveSlashState.suggestions[Math.min(slashIdx, Math.max(0, liveSlashState.suggestions.length - 1))]
        if (selected) {
          const command = `/${selected.name}`
          writeBuf('')
          setHistIdx(null)
          suppressSlashSuggestions(null)
          void onSubmit(command)
        }
        return
      }
    }

    if (key.name === 'return' && !key.meta) {
      const text = bufRef.current.trim()
      if (text.length === 0) return
      writeBuf('')
      setHistIdx(null)
      suppressSlashSuggestions(null)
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
  return (
    <box flexDirection="column" width={width} backgroundColor={theme.surface} padding={1}>
      {activeAgent ? (
        <text fg={agentTextColor}>{`@${activeAgent}${activeModel ? `/${activeModel}` : ''}`}</text>
      ) : null}
      <text fg={textColor}>{`> ${buf}${cursor}`}</text>
      {slashOpen ? (
        <SlashMenu suggestions={slashSuggestions} selectedIndex={slashIdx} />
      ) : null}
    </box>
  )
}
