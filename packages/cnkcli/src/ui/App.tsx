import React, { useEffect, useRef, useState } from 'react'
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/react'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { execSync } from 'node:child_process'
import { Composer } from './Composer.js'
import { ChatView } from './ChatView.js'
import { CockpitView } from './CockpitView.js'
import { Statusline } from './Statusline.js'
import { AgentPicker } from './AgentPicker.js'
import { BannerHeader } from './BannerHeader.js'
import { AgentChip } from './AgentChip.js'
import { ThinkingTicker } from './ThinkingTicker.js'
import { TaskList } from './TaskList.js'
import { useSubagents } from '../hooks/useSubagents.js'
import { useTail } from '../hooks/useTail.js'
import { useHistory } from '../hooks/useHistory.js'
import { readActiveAgent, writeActiveAgent } from '../state/active-agent.js'
import { readHistory, appendHistory } from '../state/history.js'
import { readMode, writeMode, type Mode } from '../state/mode.js'
import { parseSlash } from '../slash/parser.js'
import { runHandler, type HandlerContext } from '../slash/handlers.js'
import type { AdapterName } from '../daemon/adapters.js'
import type { DaemonClient, NotifyTarget } from '../daemon/client.js'
import type { Focus, PanelFocus } from './HintLine.js'
import type { AgentEvent } from '../render/types.js'
import { createRequire } from 'node:module'
const _require = createRequire(import.meta.url)
const pkg = _require('../../package.json') as { version: string }

const ADAPTERS = ['claude','codex','opencode','gemini','antigravity','mock']

/**
 * Daemon's trust boundary rejects dispatch w/o notify[] (zero-token-burn).
 * cnkcli watches JSONL directly via fs.watch so doesn't need the notify
 * file's contents — this default exists purely to satisfy the RPC
 * contract. Path is unique per dispatch (UUID) and lives in $TMPDIR; OS
 * cleans it up.
 */
function defaultNotify(): NotifyTarget[] {
  return [{ kind: 'file', path: path.join(tmpdir(), `cnkcli-notify-${randomUUID()}.json`) }]
}

export interface AppProps {
  daemon: DaemonClient
}

type Modal = null | 'agent-picker' | 'help'

// Keep at most this many user-prompt echoes in the local buffer. They appear
// first in the tail so recent prompts are visible alongside daemon events.
const MAX_USER_PROMPTS = 5

export function App({ daemon }: AppProps): React.ReactNode {
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()
  const rows = useSubagents()
  const history = useHistory(20)
  // Selection tracked by subagentId (stable across active/history churn).
  // When a row transitions active→done, its position changes but selection
  // follows the id, not the index.
  const [selectedId, setSelectedId] = useState<string | null>(null)

  // Combined list for navigation bounds. Active first, history below.
  type CombinedEntry = { subagentId: string; kind: 'active' | 'history' }
  const combined: CombinedEntry[] = [
    ...rows.map((r): CombinedEntry => ({ subagentId: r.subagentId, kind: 'active' })),
    ...history.map((h): CombinedEntry => ({ subagentId: h.subagentId, kind: 'history' })),
  ]
  const selectedIdx = selectedId
    ? combined.findIndex((c) => c.subagentId === selectedId)
    : -1
  // Effective selection: explicit if valid, else first item if any, else nothing.
  const effectiveIdx = selectedIdx >= 0
    ? selectedIdx
    : (combined.length > 0 ? 0 : -1)
  const effectiveSelectedId = effectiveIdx >= 0 ? combined[effectiveIdx].subagentId : null

  const selected = effectiveIdx >= 0 && combined[effectiveIdx].kind === 'active'
    ? rows.find((r) => r.subagentId === combined[effectiveIdx].subagentId) ?? null
    : null
  const tail = useTail(effectiveSelectedId)

  // Local user-prompt events — injected on Composer submit so the user's
  // message appears in LiveTail immediately before the daemon JSONL responds.
  // Cleared on effectiveSelectedId change so prompts don't leak across subagent
  // contexts (each conversation owns its own prompt echoes).
  const [userPrompts, setUserPrompts] = useState<AgentEvent[]>([])
  useEffect(() => { setUserPrompts([]) }, [effectiveSelectedId])

  const [activeAgent, setActiveAgent] = useState<AdapterName | null>(readActiveAgent)
  const [promptHistory, setPromptHistory] = useState<string[]>(readHistory)
  const [log, setLog] = useState<string[]>([])
  const [modal, setModal] = useState<Modal>(null)
  const [mode, setMode] = useState<Mode>(readMode)
  const [focus, setFocus] = useState<Focus>('composer')
  const [panelFocus, setPanelFocus] = useState<PanelFocus>('active')
  const [modalSubagentId, setModalSubagentId] = useState<string | null>(null)
  const [modalScroll, setModalScroll] = useState(0)

  // Branch read once at mount; falls back to null on git failure.
  const [branch] = useState<string | null>(() => {
    try {
      return execSync('git rev-parse --abbrev-ref HEAD', { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim()
    } catch {
      return null
    }
  })
  // Uptime ticks every 1s.
  const [uptimeSec, setUptimeSec] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setUptimeSec(Math.floor(process.uptime())), 1000)
    return () => clearInterval(t)
  }, [])
  // Ctrl-X Ctrl-K chord state — needs both useState (re-renders) and useRef (stale-closure-safe read in keyboard handler)
  const [, setChordPending] = useState(false)
  const chordPendingRef = useRef(false)
  const chordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const switchMode = (m: Mode): void => {
    setMode(m)
    writeMode(m)
  }

  // useKeyboard is broadcast in @opentui/react (same EventEmitter pattern as
  // Ink useInput): every active handler fires on every keypress. Composer also
  // registers useKeyboard and consumes ↑/↓ for history cycling. The focus
  // state machine below gates navigation so each focus level owns its keys.
  // Composer.tsx gates with `if (disabled) return` at top of its useKeyboard.
  // PR #420 review + feedback_useKeyboard_broadcast in memory document this
  // broadcast bug class; PR #411 for the Ink-era version of the same fix.
  useKeyboard((key) => {
    // ── Esc precedence ladder (single point of escape handling) ──────────
    if (key.name === 'escape') {
      if (modal === 'help') { setModal(null); return }
      if (modal === 'agent-picker') { setModal(null); return }
      if (focus === 'modal') { setFocus('panel'); setModalSubagentId(null); return }
      if (focus === 'panel') { setFocus('composer'); return }
      // Composer + no modal: enter panel mode if rows exist
      if (focus === 'composer' && combined.length > 0) {
        setFocus('panel')
        return
      }
      return  // noop
    }

    // ── Help modal: swallow all keys except q (Esc handled above) ────────
    if (modal === 'help') {
      if (key.sequence === 'q') setModal(null)
      return
    }
    if (modal === 'agent-picker') return // AgentPicker handles its own input

    // ── Ctrl-C → quit ────────────────────────────────────────────────────
    // opentui sets stdin raw mode so Ctrl-C arrives as a \x03 keypress
    // (NOT as SIGINT); cli.ts's process.on('SIGINT') fallback never fires
    // in raw mode. Must handle here explicitly.
    if (key.ctrl && (key.sequence === 'c' || key.sequence === '\x03' || key.name === 'c')) {
      void daemon.close().finally(() => renderer.destroy?.())
      return
    }

    // ── Modal focus — scroll keys ─────────────────────────────────────────
    if (focus === 'modal') {
      if (key.name === 'down' || key.sequence === 'j') {
        setModalScroll((s) => s + 1)
        return
      }
      if (key.name === 'up' || key.sequence === 'k') {
        setModalScroll((s) => Math.max(0, s - 1))
        return
      }
      if (key.sequence === 'g') { setModalScroll(0); return }
      if (key.sequence === 'G' || (key.shift && key.sequence === 'g')) { setModalScroll(999_999); return }
      return  // Modal swallows other keys
    }

    // ── Panel focus — Left/Right/Up/Down/Enter ────────────────────────────
    if (focus === 'panel') {
      if (key.name === 'left') { setPanelFocus('active'); return }
      if (key.name === 'right') { setPanelFocus('history'); return }
      if (key.name === 'up') {
        const next = Math.max(0, effectiveIdx - 1)
        if (combined[next]) setSelectedId(combined[next].subagentId)
        return
      }
      if (key.name === 'down') {
        const next = Math.min(combined.length - 1, effectiveIdx + 1)
        if (combined[next]) setSelectedId(combined[next].subagentId)
        return
      }
      if (key.name === 'return') {
        if (effectiveSelectedId) {
          setModalSubagentId(effectiveSelectedId)
          setModalScroll(0)
          setFocus('modal')
        }
        return
      }
      // x → cancel selected (panel focus only)
      if (key.sequence === 'x' && !key.ctrl) {
        if (selected) {
          void daemon.cancel(selected.subagentId).then((r) => {
            setLog((prev) => [
              ...prev.slice(-19),
              (r as { ok?: boolean } | undefined)?.ok !== false
                ? `cancelled ${selected.subagentId}`
                : `cancel failed: ${selected.subagentId}`,
            ])
          }).catch(() => setLog((prev) => [...prev.slice(-19), 'cancel error']))
        } else {
          setLog((prev) => [...prev.slice(-19), 'no selection to cancel'])
        }
        return
      }
      // ctrl-x ctrl-k chord → cancel all live subagents
      if (key.ctrl && key.sequence === 'x') {
        chordPendingRef.current = true
        setChordPending(true)
        if (chordTimerRef.current) clearTimeout(chordTimerRef.current)
        chordTimerRef.current = setTimeout(() => {
          chordPendingRef.current = false
          setChordPending(false)
          chordTimerRef.current = null
        }, 1000)
        return
      }
      if (chordPendingRef.current && key.ctrl && key.sequence === 'k') {
        if (chordTimerRef.current) { clearTimeout(chordTimerRef.current); chordTimerRef.current = null }
        chordPendingRef.current = false
        setChordPending(false)
        const count = rows.length
        void Promise.all(rows.map((r) => daemon.cancel(r.subagentId)))
          .then(() => setLog((prev) => [...prev.slice(-19), `cancel-all dispatched (${count})`]))
          .catch(() => setLog((prev) => [...prev.slice(-19), 'cancel-all error']))
        return
      }
      return  // Panel swallows other keys
    }

    // ── Composer-mode keys (focus === 'composer') ─────────────────────────
    // Alt-1 / Alt-2 → mode switch (before Tab so they fire first).
    if (key.meta && key.name === '1') {
      switchMode('chat')
      return
    }
    if (key.meta && key.name === '2') {
      switchMode('cockpit')
      return
    }
    if (key.name === 'tab') {
      setModal('agent-picker')
      return
    }
    // Ctrl-N / Ctrl-P → next / prev across combined active+history list
    // (backup keybinds kept alongside panel-mode Up/Down nav).
    if (key.ctrl && key.sequence === 'n' && combined.length > 0) {
      const next = Math.min(combined.length - 1, effectiveIdx + 1)
      setSelectedId(combined[next].subagentId)
      return
    }
    if (key.ctrl && key.sequence === 'p' && combined.length > 0) {
      const prev = Math.max(0, effectiveIdx - 1)
      setSelectedId(combined[prev].subagentId)
    }
  })

  const ctx: HandlerContext = {
    setActiveAgent: (n) => {
      setActiveAgent(n)
      writeActiveAgent(n)
    },
    dispatch: async (agent, intent) =>
      daemon.dispatch({ agent, intent, cwd: process.cwd(), notify: defaultNotify() }),
    cancel: async (id) => daemon.cancel(id),
    quit: () => {
      void daemon.close().finally(() => renderer.destroy?.())
    },
    showHelp: () => setModal('help'),
    log: (msg) => setLog((prev) => [...prev.slice(-19), msg]),
    cancelSelected: async () => {
      if (selected) {
        const r = await daemon.cancel(selected.subagentId)
        setLog((prev) => [
          ...prev.slice(-19),
          r.ok ? `cancelled ${selected.subagentId}` : `cancel failed: ${selected.subagentId}`,
        ])
      } else {
        setLog((prev) => [...prev.slice(-19), 'no selection to cancel'])
      }
    },
  }

  const onSubmit = async (text: string): Promise<void> => {
    appendHistory(text)
    setPromptHistory((h) => [...h, text])
    const slash = parseSlash(text)
    if (slash) {
      await runHandler(slash, ctx)
      return
    }
    if (!activeAgent) {
      ctx.log('no active agent. Tab to pick one.')
      return
    }
    // Inject user_prompt event into local tail so LiveTail renders the user's
    // message as a distinct block before the daemon JSONL arrives.
    setUserPrompts((prev) => [...prev.slice(-MAX_USER_PROMPTS + 1), { type: 'user_prompt', text }])
    try {
      const id = await daemon.dispatch({
        agent: activeAgent,
        intent: text,
        cwd: process.cwd(),
        notify: defaultNotify(),
      })
      ctx.log(`dispatched ${id}`)
    } catch (e) {
      ctx.log(`dispatch error: ${(e as Error).message}`)
    }
  }

  return (
    <box flexDirection="column" justifyContent="flex-end" width={width} height={height}>
      <BannerHeader
        version={pkg.version}
        bunVersion={process.versions.bun ?? 'node'}
        adapters={ADAPTERS}
        cwd={process.cwd()}
      />
      {selected && (selected.phase === 'init' || selected.phase === 'tool' || selected.phase === 'thinking') ? (
        <box flexDirection="column">
          <ThinkingTicker
            subagentId={selected.subagentId}
            phase={selected.phase}
            wallSec={selected.wallSec}
            tokensIn={selected.tokensIn}
            tokensOut={selected.tokensOut}
          />
          <TaskList phase={selected.phase} />
        </box>
      ) : null}
      {mode === 'chat' ? (
        <ChatView
          events={[...userPrompts, ...tail]}
          subagentId={effectiveSelectedId}
          active={rows}
          history={history}
          selectedId={effectiveSelectedId}
          focus={focus}
          panelFocus={panelFocus}
          modalSubagentId={modalSubagentId}
          modalScroll={modalScroll}
        />
      ) : (
        <CockpitView rows={rows} selectedIdx={effectiveIdx >= 0 && combined[effectiveIdx].kind === 'active' ? effectiveIdx : 0} events={[...userPrompts, ...tail]} />
      )}
      {log.length > 0 ? (
        <box flexDirection="column">
          {log.slice(-3).map((l, i) => (
            <text key={i}>{l}</text>
          ))}
        </box>
      ) : null}
      <Statusline
        rows={rows}
        selected={selected}
        daemonOk={true}
        activeAgent={activeAgent}
        mode={mode}
        historyCount={history.length}
        bunVersion={process.versions.bun ?? 'node'}
        branch={branch}
        uptimeSec={uptimeSec}
      />
      <AgentChip activeAgent={activeAgent} />
      <Composer
        activeAgent={activeAgent}
        onSubmit={onSubmit}
        history={promptHistory}
        disabled={modal !== null || focus !== 'composer'}
      />
      {modal === 'agent-picker' ? (
        <AgentPicker
          selected={activeAgent}
          onSelect={(name) => {
            ctx.setActiveAgent(name)
            setModal(null)
          }}
          onCancel={() => setModal(null)}
        />
      ) : null}
      {modal === 'help' ? (
        <box flexDirection="column" padding={1}>
          <text>cnkcli — keybinds</text>
          <text>  Tab               open AgentPicker</text>
          <text>  Esc               close AgentPicker (or this modal) / step focus back</text>
          <text>  Alt-1 / Alt-2     switch mode (chat / cockpit)</text>
          <text>  Ctrl-N / Ctrl-P   next / prev active subagent</text>
          <text>  x                 cancel selected (panel focus)</text>
          <text>  ctrl+x ctrl+k     cancel all live subagents (panel focus)</text>
          <text>  Enter             submit composer / open detail (panel focus)</text>
          <text>  Alt+Enter         newline in composer</text>
          <text>  ↑/↓ in prompt     cycle history</text>
          <text>  j/k               navigate in AgentPicker</text>
          <text> </text>
          <text>slash commands: /codingagent  /dispatch  /cancel  /help  /quit</text>
          <text> </text>
          <text>press q or Esc to close</text>
        </box>
      ) : null}
    </box>
  )
}
