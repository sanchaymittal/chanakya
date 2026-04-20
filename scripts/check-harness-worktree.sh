#!/usr/bin/env bash
# check-harness-worktree.sh — SessionStart hook: warn if orchestrator runs in main repo dir.
#
# Warn-only: never blocks, never exits non-zero.
# Outputs JSON for Claude Code's additionalContext display.
#
# SessionStart hook config (add to .claude/settings.local.json — gitignored):
#   "SessionStart": [{ "hooks": [{ "type": "command", "command": "bash scripts/check-harness-worktree.sh" }] }]

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || echo "")"
BASENAME="$(basename "$REPO_ROOT" 2>/dev/null || echo "")"

if [ -z "$REPO_ROOT" ]; then
  # Not in a git repo — silent, not our concern
  exit 0
fi

if [ "$BASENAME" = "chanakya-harness" ]; then
  echo '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"✓ Harness worktree verified. Running in dedicated chanakya-harness worktree — branch drift risk eliminated."}}'
elif [ "$BASENAME" = "chanakya" ]; then
  echo '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"⚠️ Harness session detected in main repo dir. Recommended: `bash scripts/setup-harness-worktree.sh && cd ../chanakya-harness`. Running here risks branch drift."}}'
fi
# Any other directory (sub-agent worktrees, etc.) — silent

exit 0
