# Fix B.6 — Centralize agent default model literals

## Problem

`src/agents/{gemini,claude,antigravity-cli,opencode}-agent.ts:12-26` carry `// CI-allow-literal` comments that reference a CI grep guard which does not exist in `.github/workflows/`. Per memory `feedback_ci_grep_guard_escape_hatches.md`, these escape-hatch markers should not exist; per memory `feedback_chanakya_agnostic.md`, agent / model literals should not be inline in `src/`.

## Fix

1. Create a new file `src/agents/defaults.ts` (or add to `src/agents/constants.ts` if that file exists and is appropriate) that exports the per-agent default model strings as named constants. Example:

   ```ts
   export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'
   export const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-4-6'
   export const DEFAULT_ANTIGRAVITY_MODEL = 'gemini-3.0-pro'
   export const DEFAULT_OPENCODE_MODEL = 'opencode-default'
   ```

   (Use the actual current values from each agent file — do not invent strings.)

2. Update each `*-agent.ts` to import the constant instead of inlining the literal. Remove the `// CI-allow-literal` comments now that the literal is centralized.

3. Update any tests that assert on the literal (e.g. `tests/unit/harness-oneshot-success.test.ts:48`) to import from the new defaults module rather than re-stating the literal.

4. Optionally (low priority): add a vitest snapshot test or a simple assertion file that pins the default-model map so future drift is visible in PR diffs.

## Constraints

- Files in scope: `src/agents/defaults.ts` (new) or `src/agents/constants.ts` (if existing), `src/agents/gemini-agent.ts`, `src/agents/claude-agent.ts`, `src/agents/antigravity-cli-agent.ts`, `src/agents/opencode-agent.ts`, any test file with the `// CI-allow-literal` marker.
- Do not change agent runtime behavior. Only the source location of the literal moves.
- Run `npm run build && npm test`.

## Git steps

1. `git checkout -b chore/p39-b6-agent-defaults`
2. Centralize + import + remove markers
3. `git add` in-scope files
4. `git commit -m "chore(p39/b6): centralize default model literals into agents/defaults"`
5. `git push -u origin chore/p39-b6-agent-defaults`
6. `gh pr create --title "chore(p39/b6): centralize default model literals" --body "<scope + memory rule ref>"`
7. `task_complete` with PR URL
