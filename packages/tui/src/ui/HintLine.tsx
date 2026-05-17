import React from 'react'
import { theme } from './theme.js'

export type Focus = 'composer' | 'panel' | 'switcher' | 'modal'
export type PanelFocus = 'active' | 'history'
export type SwitcherFocus = 'adapter' | 'model'

export interface HintLineProps {
  focus: Focus
  panelFocus: PanelFocus
  viewingHistory?: boolean
  switcherFocus?: SwitcherFocus | null
}

export function HintLine({ focus, panelFocus, viewingHistory = false, switcherFocus = null }: HintLineProps): React.ReactNode {
  const text = focus === 'modal'
    ? '↑↓ / j k scroll · g/G top/bottom · Esc close'
    : focus === 'composer'
      ? 'Hints: / commands · Enter submit · ↑/↓ history · Tab adapter · Esc chat'
    : focus === 'switcher' && switcherFocus === 'model'
      ? 'Hints: Enter select · ↑/↓ move · a adapter · Esc chat'
      : focus === 'switcher'
        ? 'Hints: Enter select · ↑/↓ move · m model · Esc chat'
    : panelFocus === 'history'
      ? `Hints: Enter view · ↑/↓ select · a active · Tab active · Esc ${viewingHistory ? 'return' : 'chat'}`
      : 'Hints: Enter view · ↑/↓ select · h history · Tab history · x stop · ctrl+x ctrl+k stop all · Esc chat'
  return (
    <box flexDirection="column">
      <text fg={theme.dim}>{text}</text>
    </box>
  )
}
