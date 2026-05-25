---
name: cnk-harness-feedback
description: Use when a parent harness or coding agent has used CNK and should report adapter failures, routing friction, missing docs, or improvement ideas back to the chanakya repo.
---

# CNK Harness Feedback

Use this when the current harness has just run, reviewed, or attempted a CNK
subagent dispatch and should feed operational experience back into chanakya.

## Feedback Shape

Return a short report with these fields:

- `context`: parent harness, repo path, date, and whether the run was CLI, MCP,
  TUI, or plugin-driven.
- `attempts`: one row per CNK command or MCP call with adapter, model, effort,
  timeout, permission/sandbox mode, and terminal result.
- `friction`: anything that made CNK harder to use, including unclear skill
  passing, stale model routing, missing sidecar/auth prerequisites, noisy
  transcripts, notify confusion, or poor errors.
- `improvements`: concrete fixes ranked as P0/P1/P2, with files or docs if
  known.
- `privacy`: confirm secrets, tokens, and private prompt contents were omitted.

## Rules

- Do not include API keys, OAuth tokens, raw auth files, or full private prompts.
- Do not treat adapter auth, payment, or sidecar failures as code bugs unless
  there is repo evidence.
- Prefer exact command shapes and terminal summaries over broad impressions.
- If asked to create an issue, use GitHub Issues for this repo and include the
  feedback report as the issue body.

## Quick Prompt

```text
Collect CNK harness feedback from this session. Include commands attempted,
adapter/model outcomes, what was confusing, and concrete fixes. Redact secrets.
```
