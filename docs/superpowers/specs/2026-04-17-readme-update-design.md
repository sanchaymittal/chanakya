# README Update Design — 2026-04-17

## Goal

Add real technical content to the README while preserving the punchy hook. Target: builders evaluating and installing the project. Open source framing.

## Approach

Reorder + inject (Approach B): keep hook + econ table, add real CLI demo, upgrade architecture diagram, add commands table + docs links + contributing section. Cut marketing fluff.

## Structure

1. Header + one-liner tagline
2. Unit economics table (hook for builders)
3. Install + Quick demo (`chanakya run` with real output, `run-parallel` example)
4. Architecture (real component ASCII from docs/architecture.md)
5. Commands table (6 commands, one line each)
6. Contributing (clone → install → build → test, link to AGENTS.md)
7. Docs links (cli.md, architecture.md, mcp-server.md)
8. License (ISC)

## Cut

- "A shift is happening" narrative
- Airport example
- "Why now" section
- "Who this is for" section
- "What people will say" quote
- Roadmap (stale, omitted for open source)

## Style

Fragment prose. Punchy hook → code example → ASCII diagram → fragment prose.
