## Session start

Read `handover.md` FIRST if it exists — tells you exactly where to resume (current task, active PRs, next action). Then read memory files for full context.

## session-handover skill

Local skill at `.claude/skills/session-handover/SKILL.md`.

- Trigger: `/session-handover`
- Invoke after every PR merge to update `handover.md`
- If context > 60%, update handover.md then exit — start fresh session
- Stop hook auto-reminds at session end

## chanakya-harness skill

Local skill at `.claude/skills/chanakya-harness/SKILL.md`.

- Trigger: `/chanakya-harness`
- When user types `/chanakya-harness`, read `.claude/skills/chanakya-harness/SKILL.md` and follow it exactly.
- Purpose: enforce lean harness discipline — orchestrator session delegates ALL implementation to Gemini sub-agents via `chanakya run`, never reads source files, never edits code, never debugs inline.

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:
- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- After modifying code files in this session, run `python3 -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"` to keep the graph current
