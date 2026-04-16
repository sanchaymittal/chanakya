---
name: chanakya-usage
description: Use when checking token burn, usage cost, or run history for chanakya agent runs
---

# Chanakya Token Usage

When this skill is invoked, **immediately run these commands and display the real output**. Do not show documentation — show live data.

## Step 1: Show last run

```bash
node /path/to/chanakya/dist/cli/index.js usage
```

Use the local build path. Default shows last 1 run. If no output → tell user no runs found.

## Step 2: Show more runs (if user asks)

```bash
node dist/cli/index.js usage --last <n>     # last N runs
node dist/cli/index.js usage --since <n>d   # last N days
```

Display output inline.

## Step 3: Summarize

After showing runs, output a summary:

```
--- Summary ---
Runs shown: N
Gemini runs: X  (with token data)
No-token runs: Y  (orchestrator or failed runs)

Total gemini cost: $X.XX
Harness (Claude): not tracked
```

Cost rates (built into CLI):
- gemini — in: $1.25/1M, out: $10.00/1M
- claude — in: $3.00/1M, out: $15.00/1M, cache_write: $3.75/1M, cache_read: $0.30/1M

## Notes

- `chanakya usage` scans `.chanakya/runs/` directly — bypasses SQLite DB (which is out of sync)
- Token data from `~/.gemini/tmp/<runId>-<sessionId>/chats/*.json`
- Antigravity: token data not available (binary protobuf format)
- $0.00 runs = orchestrator-only or partial/failed runs with no Gemini session
