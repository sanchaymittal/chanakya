#!/usr/bin/env bash
# setup-harness-worktree.sh — idempotent creator for the harness orchestrator worktree.
#
# Creates ../chanakya-harness as a git worktree tracking main, if it doesn't exist.
# Run once per machine; never run automatically at session start.
#
# Usage: bash scripts/setup-harness-worktree.sh

set -euo pipefail

REPO_ROOT="$(git rev-parse --show-toplevel)"
HARNESS_DIR="$(dirname "$REPO_ROOT")/chanakya-harness"

if [ -d "$HARNESS_DIR" ]; then
  # Check if it's already a registered git worktree
  if git -C "$REPO_ROOT" worktree list | grep -qF "$HARNESS_DIR"; then
    echo "✓ Harness worktree already exists at: $HARNESS_DIR"
  else
    echo "⚠ Directory $HARNESS_DIR exists but is not a registered git worktree."
    echo "  Remove it manually and re-run this script, or register it with:"
    echo "    git worktree add $HARNESS_DIR main"
  fi
else
  echo "Creating harness worktree at: $HARNESS_DIR"
  git -C "$REPO_ROOT" worktree add "$HARNESS_DIR" main
  echo "✓ Harness worktree created."
fi

echo ""
echo "To start your orchestrator session in the dedicated worktree, run:"
echo "  cd $HARNESS_DIR"
