import React, { useRef, useState } from 'react'
import { useKeyboard } from '@opentui/react'
import { theme } from './theme.js'

export interface ComposerProps {
  activeAgent: string | null
  history: string[]
  onSubmit: (text: string) => void | Promise<void>
  disabled: boolean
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
  history,
  onSubmit,
  disabled,
}: ComposerProps): React.ReactNode {
  const [buf, setBuf] = useState('')
  const bufRef = useRef('')
  const [histIdx, setHistIdx] = useState<number | null>(null)

  const writeBuf = (next: string): void => {
    bufRef.current = next
    setBuf(next)
  }

  useKeyboard((key) => {
    if (disabled) return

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
      if (histIdx === null) return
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

  const agentLabel = activeAgent ?? '(none)'
  const cursor = disabled ? '' : '█'
  const textColor = disabled ? theme.dim : theme.fg
  return (
    <box flexDirection="column">
      <text color={textColor}>
        [{agentLabel}]{' '}{'>'} {buf}{cursor}
      </text>
    </box>
  )
}
