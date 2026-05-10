import React, { useState } from 'react'
import { Box, Text, useApp, useInput } from 'ink'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Sidebar } from './Sidebar.js'
import { TailPane } from './TailPane.js'
import { Statusline } from './Statusline.js'
import { Prompt } from './Prompt.js'
import { useSubagents } from '../hooks/useSubagents.js'
import { useTail } from '../hooks/useTail.js'
import { readActiveAgent, writeActiveAgent } from '../state/active-agent.js'
import { readHistory, appendHistory } from '../state/history.js'
import { parseSlash } from '../slash/parser.js'
import { runHandler, type HandlerContext } from '../slash/handlers.js'
import type { AdapterName } from '../daemon/adapters.js'
import type { DaemonClient, NotifyTarget } from '../daemon/client.js'

/** Daemon's trust boundary rejects dispatch w/o `notify[]` (zero-token-burn
 * architecture). cnkcli watches JSONL directly via fs.watch so doesn't need
 * the notify file's contents — this default exists purely to satisfy the
 * RPC contract. Path is unique per dispatch (UUID) and lives in $TMPDIR; OS
 * cleans it up. PR #411 follow-up fix. */
function defaultNotify(): NotifyTarget[] {
  return [{ kind: 'file', path: path.join(tmpdir(), `cnkcli-notify-${randomUUID()}.json`) }]
}

export interface AppProps {
  daemon: DaemonClient
}

export function App({ daemon }: AppProps): React.ReactElement {
  const { exit } = useApp()
  const rows = useSubagents()
  const [selectedIdx, setSelectedIdx] = useState(0)
  const [activeAgent, setActiveAgent] = useState<AdapterName | null>(readActiveAgent)
  const [history, setHistory] = useState<string[]>(readHistory)
  const [log, setLog] = useState<string[]>([])
  const [helpOpen, setHelpOpen] = useState(false)
  // Focus state gates dual useInput handlers (App vs Prompt). Default to text-entry
  // so j/k/↑/↓/Ctrl-X don't fight with typing. Tab toggles. Fixes PR #411 B1.
  const [focus, setFocus] = useState<'prompt' | 'sidebar'>('prompt')

  const selected = rows[selectedIdx] ?? null
  const tail = useTail(selected?.subagentId ?? null)

  useInput((input, key) => {
    if (helpOpen) {
      if (key.escape || input === 'q') setHelpOpen(false)
      return
    }
    if (key.tab) {
      setFocus(focus === 'prompt' ? 'sidebar' : 'prompt')
      return
    }
    if (focus !== 'sidebar') return
    if (key.upArrow && rows.length > 0) setSelectedIdx(Math.max(0, selectedIdx - 1))
    if (key.downArrow && rows.length > 0) setSelectedIdx(Math.min(rows.length - 1, selectedIdx + 1))
    if (input === 'j' && rows.length > 0) setSelectedIdx(Math.min(rows.length - 1, selectedIdx + 1))
    if (input === 'k' && rows.length > 0) setSelectedIdx(Math.max(0, selectedIdx - 1))
    if (key.ctrl && input === 'x' && selected) {
      void daemon.cancel(selected.subagentId).catch((e) =>
        setLog((prev) => [...prev.slice(-19), `cancel error: ${(e as Error).message}`]),
      )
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
    quit: () => exit(),
    showHelp: () => setHelpOpen(true),
    log: (msg) => setLog((prev) => [...prev.slice(-19), msg]),
  }

  const onSubmit = async (text: string): Promise<void> => {
    appendHistory(text)
    setHistory((h) => [...h, text])
    const slash = parseSlash(text)
    if (slash) {
      await runHandler(slash, ctx)
      return
    }
    if (!activeAgent) {
      ctx.log('no active agent. /codingagent <name> first.')
      return
    }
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

  if (helpOpen) {
    const helpLines = [
      'cnkcli — keybinds',
      '  Tab            switch focus prompt ↔ sidebar',
      '  j/k or ↑/↓     navigate sidebar (sidebar focus)',
      '  Ctrl-X         cancel selected subagent (sidebar focus)',
      '  Enter          submit prompt',
      '  Alt+Enter / Ctrl-J  newline',
      '  ↑/↓ in prompt  cycle history (prompt focus)',
      '  Ctrl-C         clear prompt; on empty, quit',
      '  q              quit (when prompt empty)',
      '',
      'slash commands: /codingagent /dispatch /cancel /help /quit',
      '',
      'press q or Esc to close',
    ]
    return (
      <Box flexDirection="column" borderStyle="round">
        {helpLines.map((l, i) => (
          <Text key={i}>{l}</Text>
        ))}
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexGrow={1}>
        <Sidebar rows={rows} selectedId={selected?.subagentId ?? null} />
        <TailPane events={tail} subagentId={selected?.subagentId ?? null} />
      </Box>
      <Statusline rows={rows} selected={selected} daemonOk={true} activeAgent={activeAgent} />
      {focus === 'sidebar' ? (
        <Text dimColor>[sidebar focused — Tab to type]</Text>
      ) : null}
      <Prompt
        activeAgent={activeAgent}
        onSubmit={onSubmit}
        history={history}
        disabled={focus !== 'prompt'}
      />
      {log.length > 0 ? (
        <Box flexDirection="column">
          {log.slice(-3).map((l, i) => (
            <Text key={i} dimColor>
              {l}
            </Text>
          ))}
        </Box>
      ) : null}
    </Box>
  )
}
