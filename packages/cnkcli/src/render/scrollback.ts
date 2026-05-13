/**
 * Port of codex-rs/tui/src/insert_history.rs. Emits DECSTBM + Reverse
 * Index escape sequences via injected `write` to push finalized rows
 * above the inline viewport into the terminal's native scrollback.
 *
 * Reference: https://github.com/openai/codex/blob/main/codex-rs/tui/src/insert_history.rs
 *
 * Algorithm:
 *   1. Init: set DECSTBM scroll region to [1, height-viewportHeight].
 *      Rows above this region (none initially) and below it (the inline
 *      viewport) are unaffected by scrolling within the region.
 *   2. commitRow: save cursor → home cursor (top of region) → emit RI
 *      (scrolls region content DOWN, opening a row at top; the row that
 *      previously occupied row 1 of the region scrolls off the top into
 *      native scrollback) → write text → restore cursor.
 *   3. resize: re-emit DECSTBM with new bounds.
 *   4. dispose: reset DECSTBM (\x1b[r = full-screen scroll region).
 *
 * Multiplexer fallback: Zellij + some tmux configs mishandle DECSTBM+RI.
 * In those environments, commitRow becomes a no-op (events stay in the
 * inline LiveTail above the statusline; cnkcli still functions, user just
 * doesn't get native scrollback emission).
 */

export type Multiplexer = 'none' | 'zellij' | 'tmux'

export interface ScrollbackEmitterOptions {
  viewportHeight: number       // rows at bottom for LiveTail + Statusline + Composer
  terminalHeight: number       // current process.stdout.rows
  multiplexer: Multiplexer
  write: (s: string) => void   // typically process.stdout.write.bind(process.stdout)
}

export interface ScrollbackEmitter {
  commitRow: (text: string) => void
  resize: (newTerminalHeight: number) => void
  dispose: () => void
}

export function detectMultiplexer(env: NodeJS.ProcessEnv = process.env): Multiplexer {
  if (env.ZELLIJ) return 'zellij'
  if (env.TMUX) return 'tmux'
  return 'none'
}

export function createScrollbackEmitter(opts: ScrollbackEmitterOptions): ScrollbackEmitter {
  const { viewportHeight, multiplexer, write } = opts
  let terminalHeight = opts.terminalHeight

  // Zellij + some tmux configs mishandle DECSTBM + RI; codex documents this.
  // Fallback: no scroll region; commitRow becomes no-op.
  const enabled = multiplexer === 'none'

  function setRegion(): void {
    if (!enabled) return
    const top = 1
    // Ensure at least 2 rows in scroll region (top !== bottom)
    const bottom = Math.max(top + 1, terminalHeight - viewportHeight)
    write(`\x1b[${top};${bottom}r`)
  }

  setRegion()

  return {
    commitRow(text: string): void {
      if (!enabled) return
      // Save cursor (DECSC) → top of scroll region (CUP) → RI (scrolls
      // region content down, opens row at top; previous top row joins
      // native scrollback above) → write text → restore cursor (DECRC).
      write('\x1b[s')        // save cursor
      write('\x1b[1;1H')     // move to row 1 col 1
      write('\x1bM')          // Reverse Index
      write(text)
      write('\x1b[u')        // restore cursor
    },
    resize(newTerminalHeight: number): void {
      terminalHeight = newTerminalHeight
      setRegion()
    },
    dispose(): void {
      if (!enabled) return
      write('\x1b[r') // reset DECSTBM (full-screen scrolling region)
    },
  }
}
