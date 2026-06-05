# Privacy

cnk is local-first orchestration software. It does not run a hosted service and
does not collect telemetry of its own.

## Local Data

cnk persists runtime state under `~/.cnk/`. Depending on the command and
adapter, this may include:

- prompt text and task intent;
- working directory paths;
- adapter event streams and transcripts;
- tool call summaries, outputs, and terminal envelopes;
- usage and cost-estimate metadata;
- notification subscriptions and signing keys.

State directories are created with mode `0o700`; state files are created with
mode `0o600`.

To delete local cnk state:

```bash
rm -rf ~/.cnk
```

## Provider Data

Adapters run provider CLIs or SDKs through provider-native auth. Those tools may
store auth, memory, transcripts, telemetry, or logs in their own home
directories, such as `~/.claude/`, `~/.codex/`, and `~/.gemini/`. Review each
provider's settings before dispatching private code or prompts.

## Sharing Logs

Before sharing `cnk transcript`, `cnk tail`, `cnk usage`, `~/.cnk/subagents/*`,
or `~/.cnk/events/*`, redact private prompts, repository paths, source snippets,
tokens, cookies, and provider configuration.
