---
name: chanakya-usage
description: Use when checking token burn, run costs, or agent spend for chanakya runs. Triggers on questions like "how much did that run cost", "show me usage", "token breakdown", "what did we spend".
---

# Chanakya Usage

## Overview

Show token costs for chanakya agent runs. Reads directly from `.chanakya/runs/` (filesystem scan — SQLite DB is out of sync and returns nothing).

## Run It

```bash
node dist/cli/index.js usage              # last 1 run (default)
node dist/cli/index.js usage --last 5     # last 5 runs
node dist/cli/index.js usage --since 3d   # last 3 days
node dist/cli/index.js usage --json       # raw JSON
```

Display the output directly — do not paraphrase.

## Reading the Output

```
chanakya run <id>  <date>
  subagent  <model>  in:302.5K  out:1.1K  cached:266K  $0.39
  TOTAL $0.39
```

- **subagent line** = real Gemini token data from `~/.gemini/tmp/<runId>-*/chats/*.json`
- **TOTAL $0.00** = orchestrator-only or failed run (no Gemini session found)
- **harness (Claude)** = not tracked yet

## Cost Rates

| Agent | Input | Output | Cache write | Cache read |
|-------|-------|--------|-------------|------------|
| Gemini | $1.25/1M | $10/1M | — | — |
| Claude | $3.00/1M | $15/1M | $3.75/1M | $0.30/1M |

## Limitations

- **Antigravity**: token data unavailable (binary protobuf format — not readable)
- **Claude harness**: not yet tracked
- Runs with `$0.00` are not errors — just no matching Gemini session
