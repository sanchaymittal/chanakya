import React from 'react'
import { theme } from './theme.js'
import type { Phase } from '../render/types.js'

const VERBS = ['Chanakyaing', 'Computing', 'Pondering', 'Reasoning', 'Cogitating'] as const

export interface ThinkingTickerProps {
  subagentId: string
  phase: Phase | 'done' | 'error'
  wallSec: number
  tokensIn: number
  tokensOut: number
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0
  }
  return Math.abs(h)
}

export function ThinkingTicker({
  subagentId, phase, wallSec, tokensIn, tokensOut,
}: ThinkingTickerProps): React.ReactNode {
  if (phase !== 'init' && phase !== 'tool' && phase !== 'thinking') return null
  const verb = VERBS[hash(subagentId) % VERBS.length]
  const totalK = (((tokensIn ?? 0) + (tokensOut ?? 0)) / 1000).toFixed(1)
  return (
    <text fg={theme.accent}>{`${verb}… (${wallSec}s · ↓${totalK}k tokens · ${phase})`}</text>
  )
}
