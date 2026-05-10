import React, { useState } from 'react'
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

  useInput((input, key) => {
    if (disabled) return
    if (key.upArrow) {
      if (history.length === 0) return
      const next = histIdx === null ? history.length - 1 : Math.max(0, histIdx - 1)
      setHistIdx(next)
      setBuf(history[next])
      return
    }
    if (key.downArrow) {
      if (histIdx === null) return
      const next = histIdx + 1
      if (next >= history.length) { setHistIdx(null); setBuf(''); return }
      setHistIdx(next)
      setBuf(history[next])
      return
    }
    if (key.return) {
      // Treat ESC+Enter (alt) and Ctrl-J as newline; bare Enter submits.
      if (key.meta) { setBuf((prev) => prev + '\n'); return }
      // Functional setState: callback may be invoked twice in one microtask
      // (e.g. paste 'hello' + '\r'); closure-captured `buf` would be stale.
      setBuf((prev) => {
        if (prev.trim().length > 0) {
          onSubmit(prev)
          setHistIdx(null)
          return ''
        }
        return prev
      })
      return
    }
    if (key.ctrl && input === 'j') {
      setBuf((prev) => prev + '\n')
      return
    }
    if (key.backspace || key.delete) {
      setBuf((prev) => prev.slice(0, -1))
      return
    }
    if (key.ctrl || key.escape) return
    setBuf((prev) => prev + input)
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
