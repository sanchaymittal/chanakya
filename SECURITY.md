# Security

CNK is designed around provider-native auth. It does not store provider API
keys, OAuth tokens, or subscription credentials.

## Auth Model

Adapters read the provider's own local configuration, for example:

- Claude Code: `~/.claude/`
- Codex: `~/.codex/`
- Gemini CLI: `~/.gemini/`
- Other adapters: their provider-specific home directories or environment
  configuration

Do not copy provider auth files into this repo, issue bodies, transcripts, or
bug reports.

## Local State

CNK writes runtime state under `~/.cnk/`:

- top-level control-plane files use mode `0o600`;
- `~/.cnk/` and singleton lock directories use mode `0o700`;
- adapter streams live under `~/.cnk/subagents/`;
- CloudEvents logs live under `~/.cnk/events/`.

Signing keys for subscriptions are base64-encoded in `subs.jsonl` records; CNK
does not create sidecar key files.

## Reporting Issues

Report security concerns privately before opening a public issue. Before public
launch, enable GitHub private vulnerability reporting for
`sanchaymittal/chanakya` and use that channel for reports. Until that is
enabled, contact the repository owner out-of-band and do not publish exploit
details in an issue or discussion.

Include:

- affected CNK command or adapter;
- operating system and runtime versions;
- impact and reproduction steps;
- redacted logs only.

Never include API keys, OAuth tokens, cookies, raw provider config files, or
private prompt contents.
