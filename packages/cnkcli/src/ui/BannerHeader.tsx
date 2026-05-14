import React from 'react'
import { useTerminalDimensions } from '@opentui/react'
import { theme } from './theme.js'

const MASCOT = [
  '   .--.   ',
  '  /    \\  ',
  ' | C N K |',
  '  \\____/  ',
]

export interface BannerHeaderProps {
  version: string
  bunVersion: string
  adapters: string[]
  cwd: string
}

function collapseHome(p: string): string {
  const home = process.env.HOME
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function BannerHeader({ version, bunVersion, adapters, cwd }: BannerHeaderProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  if (width < 80) {
    return (
      <box flexDirection="row">
        <text fg={theme.fg}>{`cnkcli v${version}`}</text>
      </box>
    )
  }
  return (
    <box flexDirection="row">
      <box flexDirection="column">
        {MASCOT.map((row, i) => (
          <text key={i} fg={theme.accent}>{row}</text>
        ))}
      </box>
      <box flexDirection="column" paddingLeft={2}>
        <text fg={theme.fg}>{`cnkcli  v${version}`}</text>
        <text fg={theme.dim}>{`bun ${bunVersion}  · adapters: ${adapters.join(' ')}`}</text>
        <text fg={theme.accent}>{collapseHome(cwd)}</text>
      </box>
    </box>
  )
}
