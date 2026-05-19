import React, { useEffect, useReducer, useRef, useState } from 'react'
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
import { ModelPicker } from './ModelPicker.js'
import { BannerHeader } from './BannerHeader.js'
import { ThinkingTicker } from './ThinkingTicker.js'
import { TaskList } from './TaskList.js'
import { useSubagents } from '../hooks/useSubagents.js'
import { useTail } from '../hooks/useTail.js'
import { useHistory } from '../hooks/useHistory.js'
import { readActiveAgent, readActiveModel, writeActiveAgent, writeActiveModel } from '../state/active-agent.js'
import { readHistory, appendHistory } from '../state/history.js'
import { readMode, writeMode, type Mode } from '../state/mode.js'
import { parseSlash } from '../slash/parser.js'
import { runHandler, type HandlerContext } from '../slash/handlers.js'
import {
  ADAPTER_NAMES,
  defaultModelForAdapter,
  isModelForAdapter,
  listModelsForAdapter,
  type AdapterName,
} from '../daemon/adapters.js'
import type { DaemonClient, NotifyTarget } from '../daemon/client.js'
import type { PanelFocus } from './HintLine.js'
import type { AgentEvent, HistoryRow } from '../render/types.js'
import { createRequire } from 'node:module'
const _require = createRequire(import.meta.url)
const pkg = _require('../../../package.json') as { version: string }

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

type Modal = null | 'help'
type FocusMode = 'chat' | 'active' | 'history' | 'history-view' | 'adapter-switcher' | 'model-switcher'
interface UIState {
  focusMode: FocusMode
}
type UIAction =
  | { type: 'enter-selector'; preferred: PanelFocus }
  | { type: 'show-active' }
  | { type: 'show-history' }
  | { type: 'toggle-selector' }
  | { type: 'open-history-view' }
  | { type: 'open-adapter-switcher' }
  | { type: 'open-model-switcher' }
  | { type: 'escape' }
  | { type: 'return-chat' }
type SelectionSummary = {
  subagentId: string
  adapter: string
  model?: string
  wallSec: number
  phase?: string
  intent?: string
}

function uiReducer(state: UIState, action: UIAction): UIState {
  switch (action.type) {
    case 'enter-selector':
      return { focusMode: action.preferred }
    case 'show-active':
      return { focusMode: 'active' }
    case 'show-history':
      return { focusMode: 'history' }
    case 'toggle-selector':
      return { focusMode: state.focusMode === 'history' || state.focusMode === 'history-view' ? 'active' : 'history' }
    case 'open-history-view':
      return { focusMode: 'history-view' }
    case 'open-adapter-switcher':
      return { focusMode: 'adapter-switcher' }
    case 'open-model-switcher':
      return { focusMode: 'model-switcher' }
    case 'escape':
      if (state.focusMode === 'history-view') return { focusMode: 'history' }
      if (state.focusMode === 'adapter-switcher' || state.focusMode === 'model-switcher') return { focusMode: 'chat' }
      if (state.focusMode === 'history') return { focusMode: 'chat' }
      if (state.focusMode === 'active') return { focusMode: 'chat' }
      return state
    case 'return-chat':
      return { focusMode: 'chat' }
  }
}

// Keep at most this many user-prompt echoes in the local buffer. They appear
// first in the tail so recent prompts are visible alongside daemon events.
const MAX_USER_PROMPTS = 5

function selectExistingId<T extends { subagentId: string }>(
  list: T[],
  selectedId: string | null,
): string | null {
  if (selectedId && list.some((entry) => entry.subagentId === selectedId)) return selectedId
  return list[0]?.subagentId ?? null
}

function fmtAge(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`
  return `${Math.floor(secs / 86400)}d`
}

function historyLabel(row: HistoryRow | null): string | null {
  if (!row) return null
  const ageMs = Date.now() - (row.lastEventTs ? Date.parse(row.lastEventTs) : row.startedAt)
  const age = `${fmtAge(Math.max(0, Math.floor(ageMs / 1000)))} ago`
  return `viewing history: ${row.adapter} ${row.phase} ${age}`
}

function isAdapterSwitchKey(key: { name: string; sequence: string; shift?: boolean }): boolean {
  return key.sequence === 'A' || (key.shift === true && key.name === 'a')
}

function isModelSwitchKey(key: { name: string; sequence: string }): boolean {
  return key.sequence === 'm' || key.name === 'm'
}

export function App({ daemon }: AppProps): React.ReactNode {
  const renderer = useRenderer()
  const { width, height } = useTerminalDimensions()
  const rows = useSubagents()
  const history = useHistory()
  const [uiState, dispatchUI] = useReducer(uiReducer, { focusMode: 'chat' })
  const panelFocus: PanelFocus = uiState.focusMode === 'history' || uiState.focusMode === 'history-view'
    ? 'history'
    : 'active'
  const switcherFocus = uiState.focusMode === 'adapter-switcher'
    ? 'adapter'
    : uiState.focusMode === 'model-switcher'
      ? 'model'
      : null
  const viewingHistory = uiState.focusMode === 'history-view'
  const [selectedActiveId, setSelectedActiveId] = useState<string | null>(null)
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null)
  const effectiveSelectedActiveId = selectExistingId(rows, selectedActiveId)
  const effectiveSelectedHistoryId = selectExistingId(history, selectedHistoryId)
  const selectedActiveRow = effectiveSelectedActiveId
    ? rows.find((row) => row.subagentId === effectiveSelectedActiveId) ?? null
    : null
  const selectedHistoryRow = effectiveSelectedHistoryId
    ? history.find((row) => row.subagentId === effectiveSelectedHistoryId) ?? null
    : null
  const [viewedHistoryId, setViewedHistoryId] = useState<string | null>(null)
  const effectiveViewedHistoryId = viewingHistory && viewedHistoryId && history.some((row) => row.subagentId === viewedHistoryId)
    ? viewedHistoryId
    : null
  const viewedHistoryRow = effectiveViewedHistoryId
    ? history.find((row) => row.subagentId === effectiveViewedHistoryId) ?? null
    : null
  const displaySubagentId = effectiveViewedHistoryId ?? effectiveSelectedActiveId
  const selectedSummary: SelectionSummary | null = viewedHistoryRow
    ?? (panelFocus === 'history' ? selectedHistoryRow : selectedActiveRow)
    ?? selectedActiveRow
  const selectedActivePanelRow = selectedActiveRow
  const tailReadMode = viewingHistory && effectiveViewedHistoryId !== null ? 'full' : 'tail'
  const tail = useTail(displaySubagentId, tailReadMode)
  const historyPageRows = Math.max(4, Math.min(18, height - 12))
  const historyScrollMax = Math.max(0, tail.length - historyPageRows)
  const [historyScrollOffset, setHistoryScrollOffset] = useState(0)
  useEffect(() => { setHistoryScrollOffset(0) }, [effectiveViewedHistoryId])

  // Local user-prompt events — injected on Composer submit so the user's
  // message appears in LiveTail immediately before the daemon JSONL responds.
  // Cleared on effectiveSelectedId change so prompts don't leak across subagent
  // contexts (each conversation owns its own prompt echoes).
  const [userPrompts, setUserPrompts] = useState<AgentEvent[]>([])
  useEffect(() => { setUserPrompts([]) }, [displaySubagentId])

  const [activeAgent, setActiveAgent] = useState<AdapterName | null>(readActiveAgent)
  const [activeModelByAdapter, setActiveModelByAdapter] = useState<Partial<Record<AdapterName, string>>>(() => {
    const out: Partial<Record<AdapterName, string>> = {}
    for (const adapter of ADAPTER_NAMES) {
      const model = readActiveModel(adapter)
      if (model) out[adapter] = model
    }
    return out
  })
  const activeModel = activeAgent
    ? activeModelByAdapter[activeAgent] ?? defaultModelForAdapter(activeAgent) ?? null
    : null
  const [promptHistory, setPromptHistory] = useState<string[]>(readHistory)
  const [log, setLog] = useState<string[]>([])
  const [modal, setModal] = useState<Modal>(null)
  const [mode, setMode] = useState<Mode>(readMode)
  const blockedComposerKeyRef = useRef<string | null>(null)
  const composerBufferRef = useRef('')
  const [composerResetToken, setComposerResetToken] = useState(0)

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

  const blockComposerKey = (seq: string): void => {
    blockedComposerKeyRef.current = seq
    setTimeout(() => {
      if (blockedComposerKeyRef.current === seq) blockedComposerKeyRef.current = null
    }, 0)
  }

  const resetComposerInput = (): void => {
    setComposerResetToken((t) => t + 1)
  }

  useEffect(() => {
    if (!selectedActiveId) return
    if (rows.some((row) => row.subagentId === selectedActiveId)) return
    if (!history.some((row) => row.subagentId === selectedActiveId)) return
    setSelectedActiveId(null)
    setSelectedHistoryId((current) => current ?? selectedActiveId)
  }, [history, rows, selectedActiveId])

  const selectPanelId = (kind: PanelFocus, subagentId: string | null): void => {
    if (kind === 'active') setSelectedActiveId(subagentId)
    else setSelectedHistoryId(subagentId)
  }

  const switchPanel = (kind: PanelFocus): void => {
    dispatchUI(kind === 'active' ? { type: 'show-active' } : { type: 'show-history' })
    if (kind === 'active') {
      setViewedHistoryId(null)
    }
    const selectedId = kind === 'active' ? effectiveSelectedActiveId : effectiveSelectedHistoryId
    if (selectedId) return
    const next = kind === 'active' ? rows[0]?.subagentId ?? null : history[0]?.subagentId ?? null
    if (next) selectPanelId(kind, next)
  }

  const movePanelSelection = (kind: PanelFocus, delta: 1 | -1): void => {
    const pool = kind === 'active' ? rows : history
    if (pool.length === 0) return
    const selectedId = kind === 'active' ? effectiveSelectedActiveId : effectiveSelectedHistoryId
    const currentIdx = selectedId
      ? pool.findIndex((entry) => entry.subagentId === selectedId)
      : -1
    const baseIdx = currentIdx >= 0 ? currentIdx : 0
    const nextIdx = currentIdx < 0
      ? 0
      : Math.max(0, Math.min(pool.length - 1, baseIdx + delta))
    selectPanelId(kind, pool[nextIdx]?.subagentId ?? null)
  }

  const enterPanel = (): void => {
    if (rows.length === 0 && history.length === 0) return
    const nextPanel = rows.length > 0 ? 'active' : 'history'
    dispatchUI({ type: 'enter-selector', preferred: nextPanel })
    if (nextPanel === 'active' && !effectiveSelectedActiveId && rows[0]) {
      setSelectedActiveId(rows[0].subagentId)
    }
    if (nextPanel === 'history' && !effectiveSelectedHistoryId && history[0]) {
      setSelectedHistoryId(history[0].subagentId)
    }
  }

  const setPersistedActiveSelection = (adapter: AdapterName): void => {
    const models = listModelsForAdapter(adapter)
    if (models.length === 0) {
      setLog((prev) => [...prev.slice(-19), `adapter unavailable: ${adapter}`])
      return
    }
    setActiveAgent(adapter)
    writeActiveAgent(adapter)
    const model = activeModelByAdapter[adapter] ?? readActiveModel(adapter) ?? defaultModelForAdapter(adapter)
    if (model) {
      setActiveModelByAdapter((current) => ({ ...current, [adapter]: model }))
      writeActiveModel(adapter, model)
    } else {
      dispatchUI({ type: 'open-model-switcher' })
    }
  }

  const openAdapterSwitcher = (): void => {
    dispatchUI({ type: 'open-adapter-switcher' })
  }

  const openModelSwitcher = (): void => {
    if (!activeAgent) {
      setLog((prev) => [...prev.slice(-19), 'no active adapter. Use A or Tab to pick one.'])
      return
    }
    if (listModelsForAdapter(activeAgent).length === 0) {
      setLog((prev) => [...prev.slice(-19), `adapter unavailable: ${activeAgent}`])
      return
    }
    dispatchUI({ type: 'open-model-switcher' })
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
      dispatchUI({ type: 'escape' })
      return  // noop
    }

    // ── Help modal: swallow all keys except q (Esc handled above) ────────
    if (modal === 'help') {
      if (key.sequence === 'q') setModal(null)
      return
    }
    // ── Ctrl-C → quit ────────────────────────────────────────────────────
    // opentui sets stdin raw mode so Ctrl-C arrives as a \x03 keypress
    // (NOT as SIGINT); cli.ts's process.on('SIGINT') fallback never fires
    // in raw mode. Must handle here explicitly.
    if (key.ctrl && (key.sequence === 'c' || key.sequence === '\x03' || key.name === 'c')) {
      void daemon.close().finally(() => renderer.destroy?.())
      return
    }

    if (uiState.focusMode === 'adapter-switcher') {
      if (key.sequence === 'm' || key.name === 'tab') { dispatchUI({ type: 'open-model-switcher' }); return }
    }

    if (uiState.focusMode === 'model-switcher') {
      if (key.sequence === 'a' || key.name === 'tab') { dispatchUI({ type: 'open-adapter-switcher' }); return }
    }

    // ── Panel focus — Left/Right/Up/Down/Enter ────────────────────────────
    if (uiState.focusMode === 'active' || uiState.focusMode === 'history') {
      if (key.sequence === 'h' || key.name === 'right') { switchPanel('history'); return }
      if (key.sequence === 'a' || key.name === 'left') { switchPanel('active'); return }
      if (key.name === 'tab') {
        dispatchUI({ type: 'toggle-selector' })
        if (panelFocus === 'history') setViewedHistoryId(null)
        return
      }
      if (key.name === 'up') { movePanelSelection(panelFocus, -1); return }
      if (key.name === 'down') { movePanelSelection(panelFocus, 1); return }
      if (key.name === 'return') {
        if (panelFocus === 'history') {
          if (effectiveSelectedHistoryId) {
            setViewedHistoryId(effectiveSelectedHistoryId)
            dispatchUI({ type: 'open-history-view' })
          }
        } else {
          setViewedHistoryId(null)
        }
        return
      }
      // x → cancel selected (panel focus only)
      if (key.sequence === 'x' && !key.ctrl) {
        if (panelFocus === 'active' && selectedActivePanelRow) {
          void daemon.cancel(selectedActivePanelRow.subagentId).then((r) => {
            setLog((prev) => [
              ...prev.slice(-19),
              (r as { ok?: boolean } | undefined)?.ok !== false
                ? `cancelled ${selectedActivePanelRow.subagentId}`
                : `cancel failed: ${selectedActivePanelRow.subagentId}`,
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

    if (uiState.focusMode === 'history-view') {
      if (key.sequence === 'a' || key.name === 'left') { switchPanel('active'); return }
      if (key.name === 'tab') { switchPanel('active'); return }
      if (key.name === 'up' || key.sequence === 'k') {
        setHistoryScrollOffset((offset) => Math.max(0, offset - 1))
        return
      }
      if (key.name === 'down' || key.sequence === 'j') {
        setHistoryScrollOffset((offset) => Math.min(historyScrollMax, offset + 1))
        return
      }
      if (key.sequence === 'g') { setHistoryScrollOffset(0); return }
      if (key.sequence === 'G') { setHistoryScrollOffset(historyScrollMax); return }
      return
    }

    if (uiState.focusMode === 'chat') {
      // ── Composer-mode keys (focus === 'composer') ─────────────────────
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
        blockComposerKey(key.sequence || key.name || '\t')
        openAdapterSwitcher()
        return
      }
      if (isModelSwitchKey(key) && composerBufferRef.current === key.sequence) {
        blockComposerKey(key.sequence || key.name || 'm')
        resetComposerInput()
        openModelSwitcher()
        return
      }
      if (isAdapterSwitchKey(key) && composerBufferRef.current === (key.sequence || key.name || 'A')) {
        blockComposerKey(key.sequence || key.name || 'A')
        resetComposerInput()
        openAdapterSwitcher()
        return
      }
      if (key.ctrl && key.sequence === 'n') {
        movePanelSelection(panelFocus, 1)
        return
      }
      if (key.ctrl && key.sequence === 'p') {
        movePanelSelection(panelFocus, -1)
      }
    }
  })

  const ctx: HandlerContext = {
    setActiveAgent: (n) => { setPersistedActiveSelection(n) },
    setActiveModel: (adapter, model) => {
      if (!isModelForAdapter(adapter, model)) return
      setActiveModelByAdapter((current) => ({ ...current, [adapter]: model }))
      writeActiveModel(adapter, model)
    },
    activeAgent: () => activeAgent,
    activeModel: (adapter) => activeModelByAdapter[adapter] ?? defaultModelForAdapter(adapter) ?? null,
    dispatch: async (agent, intent) =>
      daemon.dispatch({
        agent,
        intent,
        cwd: process.cwd(),
        model: activeModelByAdapter[agent] ?? defaultModelForAdapter(agent) ?? undefined,
        notify: defaultNotify(),
      }),
    cancel: async (id) => daemon.cancel(id),
    quit: () => {
      void daemon.close().finally(() => renderer.destroy?.())
    },
    showHelp: () => setModal('help'),
    log: (msg) => setLog((prev) => [...prev.slice(-19), msg]),
    openAdapterSwitcher,
    openModelSwitcher,
    cancelSelected: async () => {
      if (selectedActivePanelRow) {
        const r = await daemon.cancel(selectedActivePanelRow.subagentId)
        setLog((prev) => [
          ...prev.slice(-19),
          r.ok
            ? `cancelled ${selectedActivePanelRow.subagentId}`
            : `cancel failed: ${selectedActivePanelRow.subagentId}`,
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
        model: activeModel ?? undefined,
        notify: defaultNotify(),
      })
      ctx.log(`dispatched ${id}`)
    } catch (e) {
      ctx.log(`dispatch error: ${(e as Error).message}`)
    }
  }

  const cockpitSelectedIdx = effectiveSelectedActiveId
    ? Math.max(0, rows.findIndex((row) => row.subagentId === effectiveSelectedActiveId))
    : 0

  const statusModeLabel = effectiveViewedHistoryId
    ? 'viewing history'
    : uiState.focusMode === 'active' || uiState.focusMode === 'history'
      ? uiState.focusMode
      : mode
  const viewingLabel = historyLabel(viewedHistoryRow)
  const chatFocus = uiState.focusMode === 'chat'
    ? 'composer'
    : uiState.focusMode === 'adapter-switcher' || uiState.focusMode === 'model-switcher'
      ? 'switcher'
      : 'panel'

  const statuslineNode = (
    <Statusline
      rows={rows}
      selected={selectedSummary}
      daemonOk={true}
      activeAgent={activeAgent}
      activeModel={activeModel}
      mode={mode}
      modeLabel={statusModeLabel}
      viewingLabel={viewingLabel}
      historyCount={history.length}
      bunVersion={process.versions.bun ?? 'node'}
      branch={branch}
      uptimeSec={uptimeSec}
    />
  )
  const composerNode = (
    <Composer
      activeAgent={activeAgent}
      activeModel={activeModel}
      onSubmit={onSubmit}
      onPanelEnter={enterPanel}
      onBufferChange={(text) => { composerBufferRef.current = text }}
      resetToken={composerResetToken}
      history={promptHistory}
      disabled={modal !== null || uiState.focusMode !== 'chat'}
      blockedSequenceRef={blockedComposerKeyRef}
    />
  )

  const switcherNode = uiState.focusMode === 'adapter-switcher' ? (
    <AgentPicker
      selected={activeAgent}
      onSelect={(name) => {
        setPersistedActiveSelection(name)
        const models = listModelsForAdapter(name)
        if (models.length === 0) {
          setLog((prev) => [...prev.slice(-19), `adapter unavailable: ${name}`])
          return
        }
        const model = activeModelByAdapter[name] ?? readActiveModel(name) ?? defaultModelForAdapter(name)
        if (model) {
          setActiveModelByAdapter((current) => ({ ...current, [name]: model }))
          writeActiveModel(name, model)
          dispatchUI({ type: 'return-chat' })
          return
        }
        dispatchUI({ type: 'open-model-switcher' })
      }}
      onCancel={() => dispatchUI({ type: 'return-chat' })}
    />
  ) : uiState.focusMode === 'model-switcher' && activeAgent !== null ? (
    <ModelPicker
      adapter={activeAgent}
      selectedModel={activeModel}
      onSelect={(model) => {
        setActiveModelByAdapter((current) => ({ ...current, [activeAgent]: model }))
        writeActiveModel(activeAgent, model)
        dispatchUI({ type: 'return-chat' })
      }}
      onCancel={() => dispatchUI({ type: 'return-chat' })}
    />
  ) : null

  return (
    <box flexDirection="column" justifyContent={viewingHistory ? 'flex-start' : 'flex-end'} width={width} height={height}>
      <BannerHeader
        version={pkg.version}
        adapters={[...ADAPTER_NAMES]}
        cwd={process.cwd()}
      />
      {selectedActivePanelRow && !viewingHistory && (
        selectedActivePanelRow.phase === 'init'
        || selectedActivePanelRow.phase === 'tool'
        || selectedActivePanelRow.phase === 'thinking'
      ) ? (
        <box flexDirection="column">
          <ThinkingTicker
            subagentId={selectedActivePanelRow.subagentId}
            phase={selectedActivePanelRow.phase}
            wallSec={selectedActivePanelRow.wallSec}
            tokensIn={selectedActivePanelRow.tokensIn}
            tokensOut={selectedActivePanelRow.tokensOut}
          />
          <TaskList phase={selectedActivePanelRow.phase} />
        </box>
      ) : null}
      {mode === 'chat' ? (
        <ChatView
          events={[...userPrompts, ...tail]}
          subagentId={displaySubagentId}
          active={rows}
          history={history}
          selectedActiveId={effectiveSelectedActiveId}
          selectedHistoryId={effectiveSelectedHistoryId}
          log={log}
          composer={composerNode}
          statusline={statuslineNode}
        switcher={switcherNode}
        viewingHistory={viewingHistory && effectiveViewedHistoryId !== null}
        focus={chatFocus}
        panelFocus={panelFocus}
        switcherFocus={switcherFocus}
        showBottomPanel={uiState.focusMode !== 'adapter-switcher' && uiState.focusMode !== 'model-switcher' && !viewingHistory}
        historyScrollOffset={historyScrollOffset}
      />
    ) : (
      <CockpitView rows={rows} selectedIdx={cockpitSelectedIdx} events={[...userPrompts, ...tail]} />
      )}
      {mode === 'cockpit' && log.length > 0 ? (
        <box flexDirection="column">
          {log.slice(-3).map((l, i) => (
            <text key={i}>{l}</text>
          ))}
        </box>
      ) : null}
      {mode === 'cockpit' ? statuslineNode : null}
      {mode === 'cockpit' ? composerNode : null}
      {modal === 'help' ? (
        <box flexDirection="column" padding={1}>
          <text>cnkcli — keybinds</text>
          <text>  Tab / A           open Adapter switcher</text>
          <text>  m                 open Model switcher</text>
          <text>  ↓                 enter active selector from composer</text>
          <text>  Esc               close help / return focus to chat</text>
          <text>  Alt-1 / Alt-2     switch mode (chat / cockpit)</text>
          <text>  Ctrl-N / Ctrl-P   next / prev in current panel</text>
          <text>  h / a / Tab       switch active/history selector</text>
          <text>  x                 cancel selected (panel focus)</text>
          <text>  ctrl+x ctrl+k     cancel all live subagents (panel focus)</text>
          <text>  Enter             submit composer / open detail (panel focus)</text>
          <text>  Alt+Enter         newline in composer</text>
          <text>  ↑ / ↓ in prompt   cycle prompt history / drop into selector</text>
          <text>  j/k               navigate switchers</text>
          <text> </text>
          <text>slash commands: /adapter  /model  /codingagent  /dispatch  /cancel  /help  /quit</text>
          <text> </text>
          <text>press q or Esc to close</text>
        </box>
      ) : null}
    </box>
  )
}
