---
name: Bug Report
about: Report a reproducible bug or unexpected behavior
title: "[Bug]: "
labels: ["type:bug", "status:triage"]
assignees: []
---

## Describe the bug
A clear and concise description of what the bug is.

Do not include API keys, OAuth tokens, cookies, raw provider auth files, or
private prompt contents.

## To Reproduce
Steps to reproduce the behavior:
1. Run `cnk ...`
2. Observe `...`
3. Run `cnk transcript <subagentId>` or `cnk tail <subagentId>` if relevant
4. See error

## Expected behavior
A clear and concise description of what you expected to happen.

## Actual behavior
A clear and concise description of what actually happened.

## Logs or transcript
Paste redacted output only. Prefer the smallest excerpt that shows the problem.

## Environment (please complete the following information):
- OS: [e.g. macOS 15, Ubuntu 24.04]
- Shell: [e.g. zsh, bash, fish]
- cnk version: [e.g. `cnk --version` if available]
- Node version: [e.g. `node --version`]
- Bun version: [e.g. `bun --version`]
- Adapter: [e.g. codex, claude-code, gemini]
- Provider CLI version/auth state: [e.g. `codex --version`, redacted auth note]

## Additional context
Add any other context about the problem here.
