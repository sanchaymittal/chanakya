/**
 * cnkcli color palette (Tokyo Night-ish). Single source of truth.
 *
 * Honors NO_COLOR env var (no-color.org). When set, all tokens are
 * undefined so opentui-react <text color={undefined}> falls through to
 * default terminal color.
 */
const colorsEnabled = process.env.NO_COLOR === undefined || process.env.NO_COLOR === ''

interface Theme {
  bg: string | undefined
  surface: string | undefined
  surfaceAlt: string | undefined
  selection: string | undefined
  border: string | undefined
  accent: string | undefined
  dim: string | undefined
  ok: string | undefined
  err: string | undefined
  warn: string | undefined
  info: string | undefined
  fg: string | undefined
  muted: string | undefined
}

export const theme: Theme = colorsEnabled
  ? {
    bg: '#16161e',
    surface: '#1f2335',
    surfaceAlt: '#24283b',
    selection: '#2a2f45',
    border: '#2f3347',
    accent: '#7aa2f7',
    dim: '#9aa3b2',
    ok: '#9ece6a',
    err: '#f7768e',
    warn: '#e0af68',
    info: '#7dcfff',
    fg: '#e5e9f0',
    muted: '#1a1b26',
  }
  : {
    bg: undefined,
    surface: undefined,
    surfaceAlt: undefined,
    selection: undefined,
    border: undefined,
    accent: undefined,
    dim: undefined,
    ok: undefined,
    err: undefined,
    warn: undefined,
    info: undefined,
    fg: undefined,
    muted: undefined,
  }

export function phaseColor(phase: string): string | undefined {
  switch (phase) {
    case 'done': return theme.ok
    case 'error': return theme.err
    case 'cancelled': return theme.warn
    case 'running':
    case 'thinking':
    case 'tool':
    case 'init':
      return theme.info
    default: return theme.muted
  }
}
