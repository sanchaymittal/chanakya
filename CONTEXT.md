# Chanakya Context

`chanakya` is the repo. `cnk` is the public product: a provider-agnostic
aggregator for coding-agent adapters with model selection per provider.

## Core Model

- **Parent harness**: the current environment driving work. Examples: Codex,
  Claude Code, Gemini CLI, OpenCode, CI, or a shell.
- **Adapter**: a provider-specific bridge that launches one coding agent or
  model family through its native SDK/CLI/auth.
- **Ephemeral subagent**: a coding agent launched for one bounded task. It
  starts with task-local context, uses provider-native memory/auth, emits
  structured events, and exits. It is not a persistent chat session.
- **CNK daemon**: the local supervisor that owns process lifecycle, adapter
  event streams, CloudEvents terminal logs, append-only JSONL control-plane
  stores, and notification delivery.
- **CNK CLI/MCP/TUI**: three surfaces over the same daemon behavior. Pick the
  surface by caller ergonomics, not capability.

## Product Positioning

CNK exists because coding-agent harnesses tend to bind orchestration to one
model family and one subscription. Real work benefits from routing:

- use the current harness for orchestration;
- delegate bounded subtasks to another provider/model when it is cheaper,
  better suited, or has remaining subscription capacity;
- preserve an explicit start/end boundary so subagents behave like tools, not
  unmanaged long-lived collaborators.

## Subagent Use Cases

- implementation slices with disjoint file ownership;
- investigation and codebase mapping;
- code review and risk finding;
- test generation or focused verification;
- documentation or migration passes;
- model/provider comparison for a bounded question.

## Naming Notes

Use `cnk` for the public product, CLI, package family, daemon, and docs. Treat
`Chanakya` as the repository/origin-story name only; do not introduce it as a
second product brand.
