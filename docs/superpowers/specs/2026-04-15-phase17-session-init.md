# Phase 17: Session-Init Hook Specification

## Problem
Claude currently executes multiple bash commands at the beginning of each session to ascertain the project's current state, including active phases, planned tasks, and ongoing runs. This manual process is repetitive, inefficient, and can lead to token waste and delays in context acquisition.

## Solution
Implement a `SessionStart` hook that automatically detects and structures key project state information. This hook will execute a shell script at the beginning of every session, providing a pre-computed, structured markdown output as `additionalContext` to Claude. This eliminates the need for Claude to run individual commands for context gathering.

## Design
- **Hook Script Location:** `.claude/hooks/session-init.sh`
- **Output Format:** Structured markdown, as specified in the task description (refer to the "What to build" section, point 1, for the exact markdown structure). This output will be fed to Claude as `additionalContext`.
- **`settings.json` Wiring:** A `SessionStart` entry will be added to `.claude/settings.json`, pointing to the execution of the `session-init.sh` script via `bash .claude/hooks/session-init.sh`.
- **Performance:** The script must be designed for speed, completing its execution in less than 1 second, and handle gracefully cases where directories like `.chanakya/runs/` might be missing.

## Non-goals
- The script itself will not contain interactive prompts or directly ask the user questions. Its sole purpose is to provide structured context. Claude will use this context to formulate targeted questions for the user.
- The script will not be responsible for writing to `session.json` or any other session-specific state files. Its role is purely informational for Claude's context.