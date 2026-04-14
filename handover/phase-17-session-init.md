# Session Handover — Phase 17: session-init
updated: 2026-04-15
phase: 17
status: active
last_completed: phase file created
next_task: design + implement chanakya session initializer
active_prs: none
active_runs: none
resume: |
  Phase 17: build a session initializer — `init.md` (or skill) that runs at every new session start
  and asks a few scoped questions to set up context quickly.

context: |
  Goal: structured session onboarding instead of relying purely on CLAUDE.md session-start instructions.
  
  Core idea from user:
  - A file/skill that triggers at session start
  - Asks: "Is this a chanakya-harness session?"
  - Based on answer, initializes the right workflow (harness mode, plain orchestration, etc.)
  - Captures whatever is needed for the session upfront rather than discovering it mid-task
  
  Design questions to resolve:
  - Format: skill at .claude/skills/chanakya-init/SKILL.md vs INIT.md in project root?
  - Trigger: manual (/chanakya-init) vs auto via SessionStart hook?
  - Questions to ask: harness? which phase? any active runs?
  - Output: sets env or config for the session
  
  Principle: keep it short — 2-3 targeted questions, not a long questionnaire.
  This complements (not replaces) the session-start instructions in CLAUDE.md.
  
  Branch: chanakya/phase17session-init/feat-session-init
  Dispatch via chanakya-harness.
