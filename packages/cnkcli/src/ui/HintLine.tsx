import React from 'react'
import { theme } from './theme.js'

export type Focus = 'composer' | 'panel' | 'modal'
export type PanelFocus = 'active' | 'history'

export interface HintLineProps {
  focus: Focus
  panelFocus: PanelFocus
}

export function HintLine({ focus }: HintLineProps): React.ReactNode {
  if (focus === 'composer') return null
  const text = focus === 'modal'
    ? '↑↓ / j k scroll · g/G top/bottom · Esc close'
    : '↑↓ nav · ←→ panel · Enter detail · x cancel · ctrl+x ctrl+k cancel-all · Esc back'
  return (
    <box flexDirection="column">
      <text fg={theme.dim}>{text}</text>
    </box>
  )
}
