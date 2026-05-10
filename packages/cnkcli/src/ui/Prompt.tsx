import React, { useRef, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import type { AdapterName } from '../daemon/adapters.js'

export interface PromptProps {
  activeAgent: AdapterName | null
  onSubmit(text: string): void
  history: string[]
  /** When true, prompt ignores all keystrokes (sidebar has focus). PR #411 B1. */
  disabled?: boolean
}

export function Prompt({ activeAgent, onSubmit, history, disabled = false }: PromptProps): React.ReactElement {
  const [buf, setBuf] = useState('')
  const [histIdx, setHistIdx] = useState<number | null>(null)
  // Shadow ref tracking the live buffer. Two reasons:
  // 1. Paste-batch microtask: when two stdin events fire before React
  //    re-renders, useInput's closure-captured `buf` is stale — ref is
  //    always fresh because we mutate it synchronously alongside setBuf.
  // 2. Enter handler reads `bufRef.current` and calls `onSubmit` OUTSIDE
  //    any setState updater — avoids React's "no side effects in updater"
  //    rule and the "Cannot update component X while rendering Y" warning.
  // PR #411 follow-up fix B2 (replaces T12's setBuf-with-side-effects form).
  const bufRef = useRef('')
  const writeBuf = (next: string): void => {
    bufRef.current = next
    setBuf(next)
  }

  useInput((input, key) => {
    if (disabled) return
    if (key.upArrow) {
      if (history.length === 0) return
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1)
      setHistIdx(next)
      writeBuf(history[next])
      return
    }
    if (key.downArrow) {
      if (histIdx === null) return
      const next = histIdx + 1
      if (next >= history.length) { setHistIdx(null); writeBuf(''); return }
      setHistIdx(next)
      writeBuf(history[next])
      return
    }
    if (key.return) {
      // Treat ESC+Enter (alt) and Ctrl-J as newline; bare Enter submits.
      if (key.meta) { writeBuf(bufRef.current + '\n'); return }
      const captured = bufRef.current
      if (captured.trim().length > 0) {
        writeBuf('')
        setHistIdx(null)
        onSubmit(captured)
      }
      return
    }
    if (key.ctrl && input === 'j') {
      writeBuf(bufRef.current + '\n')
      return
    }
    if (key.backspace || key.delete) {
      writeBuf(bufRef.current.slice(0, -1))
      return
    }
    if (key.ctrl || key.escape) return
    writeBuf(bufRef.current + input)
  })

  const lines = buf.split('\n')
  return (
    <Box flexDirection="column">
      {lines.map((l, i) => (
        <Text key={i} dimColor={disabled}>{i === 0 ? '> ' : '… '}{l}{i === lines.length - 1 && !disabled ? '▎' : ''}</Text>
      ))}
      <Text dimColor>active={activeAgent ?? '(none — /codingagent <name>)'}</Text>
    </Box>
  )
}
