# cnk

Give a job from one coding agent to another, and get the answer back from one command.

```bash
cnk run --agent codex --format summary 'Review this diff. Worst problem first.'
```

Claude Code, Codex, Gemini CLI and the others each have their own login, their own way of starting and their own idea of what output looks like. cnk sits between them. The agent you're working in runs the command above, another agent does the job under its own login, and you get back a summary, a transcript, and an exit code that a script can use.

The agent that asked doesn't keep checking whether the job is done, because every check costs tokens. It waits on one command, and cnk wakes it when the answer is there. If cnk itself dies in the middle of a job, it looks at its unfinished jobs when it starts again, and one whose process is gone shows up as failed instead of still running.

It's a pre-release (0.1.1, June 2026).

## Try it without any accounts

You need Node 20 and [Bun](https://bun.sh) 1.3 or newer.

```bash
npm install -g @sanchaymittal/cnk
cnk run --agent mock --format text 'hello'
```

`mock` is a pretend agent for checking the install. For a real one, install and sign in to that agent first, then use its name. If you only use agents that come as a command line tool, `npm install -g @sanchaymittal/cnk --omit=optional` skips the three large SDKs.

## Agents it can call

| What you can see while it works | Agents |
|---|---|
| Each tool it uses, and the result | `claude-code`, `codex`, `cursor`, `gemini`, `mimo`, `opencode` |
| Only the text it prints | `aider`, `amp`, `antigravity`, `auggie`, `goose`, `openhands`, `qwen` |

For Codex, some of those tool events are put together after the step has finished. What each agent does and doesn't report is written down in [`stream-contracts.ts`](packages/adapters/src/adapters/stream-contracts.ts).

## Commands

| Command | What it does |
|---|---|
| `cnk run` | Runs one job and waits for the answer |
| `cnk dispatch` | Starts a job and tells you when it's done, through a file or a command you name |
| `cnk` | Opens the terminal screen, to pick an agent and watch it work |
| `cnk transcript`, `cnk usage` | Shows what an agent did, and the tokens it used where the agent reports them |

`cnk run` exits with 0 when the job is done, 1 on an error, 124 on a timeout and 130 if you cancel it.

## Before you point it at real code

Some of these agents are started with their approval questions turned off, since nobody is there to answer them. Run cnk in a folder you're willing to let them change, and read the transcript before you commit.

Prompts, transcripts and usage are kept in `~/.cnk/` on your own machine, readable only by you. cnk holds no API keys. See [SECURITY.md](SECURITY.md) and [PRIVACY.md](PRIVACY.md).

## How it got here

It started in April 2026 as something much bigger, a framework that planned the work as well as running the agents. In May I dropped that and kept the part that passes a job across. An MCP server went too, in June. A coding agent can already run a shell command, so that's how it calls cnk.

## Working on it

```bash
git clone https://github.com/sanchaymittal/chanakya
cd chanakya
npm install
npm run build
npm test
```

One background process owns the agents and their logs. The command line and the terminal screen are both thin clients of it. [`packages/daemon/README.md`](packages/daemon/README.md) explains how that works, and [`docs/model-catalog.md`](docs/model-catalog.md) lists which model each agent uses by default.

The repository is named after Chanakya, the strategist. ISC license.
