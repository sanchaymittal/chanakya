/**
 * cnkcli color palette (Tokyo Night-ish). Single source of truth.
 *
 * Honors NO_COLOR env var (no-color.org). When set, all tokens are
 * undefined so opentui-react <text color={undefined}> falls through to
 * default terminal color.
 */
const colorsEnabled = process.env.NO_COLOR === undefined || process.env.NO_COLOR === ''

interface Theme {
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
    accent: '#7aa2f7',
    dim: '#565f89',
    ok: '#9ece6a',
    err: '#f7768e',
    warn: '#e0af68',
    info: '#7dcfff',
    fg: '#c0caf5',
    muted: '#414868',
  }
  : {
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
