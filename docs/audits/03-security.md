# Audit 03 — Security & Code Setup

**Date:** 2026-06-14
**Method:** CSO-lens review (secrets, supply chain, CI/CD, trust boundary, local IPC, event signing, LLM/agent surface). Surface gathered mechanically by a subagent; every load-bearing claim re-verified against source + live `npm audit` this session. Nothing asserted from prior memory or commit messages. Product surface is daemon + CLI + TUI (MCP shim removed — see audit 02).

---

## Verdict

cnk has a **strong, defense-in-depth local-first security posture — well above average for its category.** No secrets in the tree, restrictive file/socket permissions, a real trust boundary on the dispatch path, and explicit hardening against env/library-injection on the exec-notify path. The two things worth a maintainer's attention are **supply-chain hygiene** (a critical + high, both fixed in this PR; eight deep-transitive moderates deferred) and the **default permission posture** (a deliberate, but under-documented, "run with full access" default).

| Area | State |
|---|---|
| Secrets in repo | ✅ None found |
| Local IPC (UDS socket) | ✅ 0600, no TOCTOU |
| Dispatch trust boundary | ✅ Strong (strip + validate) |
| Exec-notify injection guards | ✅ Strong (LD_PRELOAD/DYLD/`..` blocked) |
| Event signing | ✅ HMAC-SHA256, timing-safe, rotated |
| File/state permissions | ✅ 0600/0700 throughout |
| CI/CD | ✅ Safe triggers; ⚠️ minor hardening |
| Supply chain | ⚠️ 1 critical + 1 high **(fixed this PR)**; 8 moderate (deferred) |
| Default permission posture | ⚠️ `bypassPermissions` / `workspace-write` by default |

## 1. Strengths (verified, code-anchored)

- **No hardcoded secrets.** Grep for key/token/PEM/`Bearer` patterns across `src` returns only env reads (`process.env.OPENAI_API_KEY`, `codex.ts`) and a display-redaction regex (`tui/render/event-model.ts`). Clean.
- **UDS socket is `0600` with the TOCTOU window closed.** `process.umask(0o077)` is set *before* `listen()` so the socket is born `0600`; `chmodSync(...,0o600)` is belt-and-suspenders ([uds-server.ts:62-70](packages/runtime/src/transport/uds-server.ts:62)). Only the owning user can speak to the daemon.
- **Dispatch trust boundary.** All `_`-prefixed internal fields are stripped before the engine sees caller input ([dispatch-contract.ts:104-105](packages/daemon/src/execution/dispatch-contract.ts:104)); `intent` is capped at 256 KB; `cwd` must be absolute and is rejected for `..` traversal; `agent`/`effort`/`permissionMode`/`sandboxMode` are enum-validated; a push `notify[]` is required.
- **Exec-notify is hardened against injection** ([validate-target.ts:15-41](packages/event/src/event-protocol/validate-target.ts:15)): file paths must be absolute with no `..`; exec `cmd` rejects `./` and `..` and non-absolute paths containing `/`; and the env allow-list **blocks `LD_PRELOAD`, `LD_LIBRARY_PATH`, all `DYLD_*`, and reserves `CNK_*`** — explicit defense against shared-library hijacking of spawned notify hooks. This is unusually thorough.
- **Event signing.** Terminal envelopes are HMAC-SHA256-signed over `timestamp\nnonce\nbody` with a 384-bit key; verification is **timing-safe** (`timingSafeEqual`) and time-windowed; key rotation keeps the old key for a 5-minute grace ([hmac.ts](packages/event/src/event-protocol/hmac.ts), [rotate-signing-key.ts](packages/daemon/src/rpc-tools/rotate-signing-key.ts)).
- **Restrictive state perms throughout.** `~/.cnk` and subdirs `0700`; all JSONL stores, the signing-key store, lock pid file, and worker payloads `0600` ([private-state.ts](packages/runtime/src/runtime/private-state.ts), [jsonl-store.ts:150](packages/storage/src/storage/jsonl-store.ts:150)).
- **CI is safe.** Three workflows (`build`, `test`, `pr-lint`) use only `push`/`pull_request` — **no `pull_request_target`/`workflow_run`**, no `${{ secrets.* }}`, and `github.head_ref` is used only inside a regex check, never interpolated into a `run:` step (no script-injection).

## 2. Findings (prioritized)

**P1 — Supply chain: 1 critical + 1 high in the production tree (FIXED in this PR).**
`npm audit` reported `shell-quote@1.8.3` (**critical**, newline-escape; reachable via `@opentui/react → react-devtools-core`) and `fast-uri@<=3.1.1` (**high**, path-traversal/host-confusion; via `claude-agent-sdk → mcp-sdk → ajv`). Both are deep-transitive with low practical reachability on cnk's hot path, but both have patched releases. This PR pins them via root `overrides` (`shell-quote@1.8.4`, `fast-uri@3.1.2`) — patch bumps within the parents' accepted ranges. Post-fix audit: **0 critical, 0 high**. A later Antigravity adapter change also removed the private wrapper path that previously brought in Ink transitively.

**P2 — Default permission posture is "full access".**
A dispatched subagent runs with `permissionMode: 'bypassPermissions'` (claude-code, [claude.ts:58](packages/adapters/src/adapters/claude.ts:58)) and `sandboxMode: 'workspace-write'` (codex) **unless the caller sets them**. This is a deliberate choice for headless orchestration, but it means an over-broad or attacker-influenced `intent` embedded in a host agent gets write/tool access by default. Recommendation: document this prominently in SECURITY.md and the skill, and consider whether the *safe* default should be read-only with an explicit opt-in to write modes. (Finding, not a fix — behavior change needs its own decision.)

**P3 — Eight moderate transitive advisories (deferred).**
`hono`, `ws`, `qs`, `postcss`, `ip-address`/`express-rate-limit`, and `@anthropic-ai/sdk` (the "insecure default file permissions in the **memory tool**" advisory — a tool cnk does not use). Most sit under `mcp-sdk`, now reachable only transitively through `claude-agent-sdk`. None are on cnk's exercised path. Track with `npm audit`; bump when upstream SDKs release. Not worth risky overrides now.

**P3 — CI hardening (low).**
Workflows declare no top-level `permissions:` block (defaults to a broad `GITHUB_TOKEN`) and pin actions to floating tags (`actions/checkout@v4`) rather than commit SHAs. Low risk (no secrets, read-only jobs) but cheap to harden: add `permissions: contents: read` and SHA-pin actions.

## 3. LLM / agent injection surface

The `intent` string flows from CLI/RPC input through `validateDispatchInput` (256 KB cap, `_`-strip) into the adapter as the LLM `prompt` ([claude.ts:146](packages/adapters/src/adapters/claude.ts:146)). It is **not** interpolated into a shell or eval'd — it is a prompt, by design, so there is no command-injection here. The real exposure is the §2-P2 permission posture: a prompt-injected subagent runs with write access by default. The exec-notify path (§1) is the other untrusted-input channel and is well-guarded.

## 4. What this PR fixes

- Adds root `overrides` pinning `shell-quote@1.8.4` and `fast-uri@3.1.2`, clearing the **critical and high** advisories (reconciles `package-lock.json` + `bun.lock`). Build + full suite verified green after the bump.
- `docs/audits/03-security.md` (this file).

## 5. Deferred to follow-up issues

- Decide the default permission posture (read-only default + explicit write opt-in) and document it in SECURITY.md + the skill.
- Track the 8 moderate transitive advisories; bump when `claude-agent-sdk`/`mcp-sdk` release.
- CI hardening: add `permissions: contents: read`; SHA-pin third-party actions.
- Remove the apparently-unused root `ink` devDependency (TUI is OpenTUI) — see audit 04.
