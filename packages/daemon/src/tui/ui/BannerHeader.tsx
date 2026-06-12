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
  adapters: string[]
  cwd: string
}

function collapseHome(p: string): string {
  const home = process.env.HOME
  if (home && p.startsWith(home)) return '~' + p.slice(home.length)
  return p
}

export function BannerHeader({ version, adapters, cwd }: BannerHeaderProps): React.ReactNode {
  const { width } = useTerminalDimensions()
  if (width < 80) {
    return (
      <box flexDirection="row">
        <text fg={theme.fg}>{`cnkcli v${version}`}</text>
      </box>
    )
  }
  let adaptersStr = adapters.join(' ')
  const maxListWidth = width - 22
  if (adaptersStr.length > maxListWidth) {
    // Truncate the list of adapters so that it fits neatly on a single line
    // without wrapping and pushing down the rest of the TUI layout.
    const words: string[] = []
    let currentLen = 0
    for (const adapter of adapters) {
      // Calculate length of the next adapter string including space separator
      const nextLen = currentLen + (currentLen > 0 ? 1 : 0) + adapter.length
      // Keep space for the trailing ellipsis ' ...'
      if (nextLen + 4 > maxListWidth) {
        break
      }
      words.push(adapter)
      currentLen = nextLen
    }
    adaptersStr = words.join(' ') + ' ...'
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
        <text fg={theme.dim}>{`adapters: ${adaptersStr}`}</text>
        <text fg={theme.accent}>{collapseHome(cwd)}</text>
      </box>
    </box>
  )
}
