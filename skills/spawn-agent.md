# Selecting a Coding Agent

Load this skill before spawning any agent. Use `chanakya list` to get a live, availability-filtered list of agents and models instead of relying on hardcoded values.

## Step 1 — Query available models for your task

```bash
chanakya list --intent <intent> --effort <effort> --json
```

**intent** — pick the one that best matches the task:
- `coding` — implement, fix, refactor code
- `reasoning` — design decisions, architecture, analysis
- `reviewing` — code review, audit, quality check
- `text` — documentation, prose, summaries
- `image` — image generation or analysis

**effort** — pick based on task complexity:
- `low` — fast, cheap; good for straightforward impl tasks
- `medium` — balanced; good for most tasks
- `high` — more capable; use for complex logic or large context
- `xhigh` — near-max capability; use for hard reasoning or nuanced review
- `max` — maximum capability; use sparingly, most expensive

## Step 2 — Pick the top result

Use the first entry in the returned JSON array (sorted: available + quota-ok first, then closest effort match).

If the list is empty or all entries are unavailable/exhausted → **stop and report to user**. Do NOT fallback silently.

## Step 3 — Spawn

```bash
chanakya run --agent <agent> --model <model> '<task intent>'
```

## Example usage patterns

```bash
# Task: implement a new TypeScript utility function
chanakya list --intent coding --effort medium --json
# → [{ "agent": "gemini", "model": "gemini-3-flash-preview", ... }, ...]
chanakya run --agent gemini --model gemini-3-flash-preview 'implement parseConfig() in src/config.ts'

# Task: code review a pull request
chanakya list --intent reviewing --effort low --json
# → [{ "agent": "gemini", "model": "gemini-3.1-flash-lite-preview", ... }, ...]
chanakya run --agent gemini --model gemini-3.1-flash-lite-preview 'review PR #42 for correctness'

# Task: architectural design decision
chanakya list --intent reasoning --effort high --json
# → [{ "agent": "gemini", "model": "gemini-3.1-pro-preview", ... }, ...]
chanakya run --agent gemini --model gemini-3.1-pro-preview 'design the caching layer for the registry'
```
