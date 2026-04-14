# Phase 15: gemini-md

**Status:** planned  
**Goal:** Add `GEMINI.md` to repo root as tracked redirect to `CLAUDE.md`, mirroring the AGENTS.md pattern from Phase 12.

## Background

Code review on Phase 12 flagged: `GEMINI.md` remains in `.gitignore` while `AGENTS.md` was unignored. Decision deferred. This phase makes the decision explicit: track `GEMINI.md` as a one-liner redirect, same pattern as `AGENTS.md`.

Gemini CLI looks for `GEMINI.md` in the repo root for agent instructions. Without it, Gemini CLI sessions won't pick up the session protocol.

## Scope

- Remove `GEMINI.md` from `.gitignore`
- Create `GEMINI.md` with content: `See CLAUDE.md.`
- Update `handover.md` phase status

## Task List

- [ ] Remove `GEMINI.md` from `.gitignore`
- [ ] Create `GEMINI.md` → `See CLAUDE.md.`
- [ ] Commit + PR
- [ ] Merge

## Notes

- Identical pattern to Phase 12 (AGENTS.md)
- No content changes to `CLAUDE.md`
