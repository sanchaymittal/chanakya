## Orchestrator Worktree

The harness orchestrator session (the Claude Code session that dispatches sub-agents) must run in the **dedicated harness worktree** at `../chanakya-harness`, not in the main repo directory. Running in the main repo risks branch drift when `git pull` or `gh pr merge` touches HEAD.

### One-time setup

```bash
bash scripts/setup-harness-worktree.sh   # idempotent: creates ../chanakya-harness if absent
cd ../chanakya-harness                    # start your orchestrator session here
```

### SessionStart hook (personal, gitignored)

Add the following to `.claude/settings.local.json` to get a warn-only reminder at session start:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bash scripts/check-harness-worktree.sh"
          }
        ]
      }
    ]
  }
}
```

`settings.local.json` is gitignored per project convention (see `feedback_settings_local_json.md` memory) — do not commit it. The hook is warn-only and never blocks the session.

Sub-agents (Gemini, Claude via Agent tool) already isolate themselves into `.chanakya/worktrees/` or `.claude/worktrees/`. Only the orchestrator session needs this convention.

## Session start

Discover phases by scanning the `handover/` directory — no central index table to read:

```bash
ls handover/phase-*.md | sort
```

Parse the `phase:`, `status:`, and the title line from each file to build the index. Then:

1. List all phases with their status
2. If one `active` phase → auto-load its phase file
3. If multiple `active` phases → ask user which phase to work on, load that phase file
4. If no `active` phases → ask user for new phase name, auto-increment phase number, create phase file
5. If selected phase file was modified recently (check filesystem mtime with `stat`) → warn: "⚠ Phase N was modified recently — another session may be active on this phase."

After loading the phase file, read memory files for full context.

## session-handover skill

Skill at `skills/session-handover/SKILL.md`.

- Trigger: `/session-handover` (Claude Code)
- Invoke after every PR merge to update the active phase file
- If context > 60%, update active phase file then exit — start fresh session
- Stop hook auto-reminds at session end

## chanakya skill

Skill at `skills/chanakya/SKILL.md` (canonical). Loaded by all agents.

- Trigger: `/chanakya` (Claude Code)
- Purpose: enforce lean harness discipline — orchestrator session delegates ALL implementation to sub-agents via `chanakya run`, never reads source files, never edits code, never debugs inline.
- Note: orchestrator session should run in `../chanakya-harness` worktree (see "Orchestrator Worktree" section above) to prevent branch drift.

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:
- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- After modifying code files in this session, run `python3 -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"` to keep the graph current
