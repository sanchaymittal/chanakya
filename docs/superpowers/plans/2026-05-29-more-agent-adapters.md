# More Coding-Agent Adapters Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add support for more coding-agent CLIs while keeping CNK's daemon-first adapter contract uniform.

**Architecture:** Add a small reusable CLI adapter module for headless agents that emit stdout/stderr, then register concrete adapters for Qwen Code, Cursor Agent, Aider, Goose, Amp, Auggie, and OpenHands. Qwen and Cursor get stream-json translators because their headless protocols are structured; the other provider CLIs start as text-output adapters with explicit synthetic stream contracts.

**Tech Stack:** TypeScript, Bun/Vitest, `node:child_process`, existing `AgentAdapter` and model catalog interfaces.

---

### Task 1: Shared Headless CLI Runner

**Files:**
- Create: `packages/adapters/src/adapters/headless-cli.ts`
- Test: `packages/adapters/tests/headless-cli.test.ts`

- [ ] **Step 1: Write failing tests** proving the runner emits init, message chunks, synthetic usage, done summary, and maps non-zero exits to `error`.
- [ ] **Step 2: Run `npm test --workspace @sanchaymittal/cnk-adapters -- headless-cli.test.ts`** and verify the new tests fail because the module does not exist.
- [ ] **Step 3: Implement `HeadlessCliAgentAdapter`** with injectable spawn for tests, cancellation, stdout line buffering, stderr capture, and terminal idempotence.
- [ ] **Step 4: Run the focused adapter tests** and commit `feat(adapters): add headless CLI adapter base`.

### Task 2: Qwen Code Adapter

**Files:**
- Create: `packages/adapters/src/adapters/qwen.ts`
- Modify: `packages/adapters/src/adapters/index.ts`
- Modify: `packages/adapters/src/adapters/catalog.ts`
- Modify: `packages/adapters/src/adapters/stream-contracts.ts`
- Test: `packages/adapters/tests/qwen-adapter.test.ts`
- Test: `packages/adapters/tests/model-catalog.test.ts`
- Test: `packages/adapters/tests/adapter-stream-contract.test.ts`

- [ ] **Step 1: Write failing tests** for Qwen stream-json translation: system init, assistant text, result usage, success terminal, and error terminal.
- [ ] **Step 2: Run focused tests** and verify failures reference missing Qwen exports/catalog entries.
- [ ] **Step 3: Implement `QwenAgentAdapter`** that runs `qwen -p <intent> --output-format stream-json --include-partial-messages --yolo`, translates documented result/assistant events, and exposes curated Qwen model IDs.
- [ ] **Step 4: Run focused tests** and commit `feat(adapters): add qwen code adapter`.

### Task 3: Cursor Agent Adapter

**Files:**
- Create: `packages/adapters/src/adapters/cursor.ts`
- Modify: `packages/adapters/src/adapters/index.ts`
- Modify: `packages/adapters/src/adapters/catalog.ts`
- Modify: `packages/adapters/src/adapters/stream-contracts.ts`
- Test: `packages/adapters/tests/cursor-adapter.test.ts`

- [ ] **Step 1: Write failing tests** that assert Cursor command construction uses `cursor-agent -p --output-format stream-json <intent>` and model overrides are forwarded.
- [ ] **Step 2: Run focused tests** and verify failures reference missing Cursor exports/catalog entries.
- [ ] **Step 3: Implement `CursorAgentAdapter`** with a stream-json parser, native message/tool events, and synthetic usage.
- [ ] **Step 4: Run focused tests** and commit `feat(adapters): add cursor agent adapter`.

### Task 4: Aider Adapter

**Files:**
- Create: `packages/adapters/src/adapters/aider.ts`
- Modify: `packages/adapters/src/adapters/index.ts`
- Modify: `packages/adapters/src/adapters/catalog.ts`
- Modify: `packages/adapters/src/adapters/stream-contracts.ts`
- Test: `packages/adapters/tests/aider-adapter.test.ts`

- [ ] **Step 1: Write failing tests** that assert Aider command construction uses `aider --yes-always --no-auto-commits --message <intent>` and model overrides are forwarded.
- [ ] **Step 2: Run focused tests** and verify failures reference missing Aider exports/catalog entries.
- [ ] **Step 3: Implement `AiderAgentAdapter`** via the shared headless runner with text output and synthetic usage.
- [ ] **Step 4: Run focused tests** and commit `feat(adapters): add aider adapter`.

### Task 5: Surface, Docs, and Regression Verification

**Files:**
- Create: `packages/adapters/src/adapters/goose.ts`
- Create: `packages/adapters/src/adapters/amp.ts`
- Create: `packages/adapters/src/adapters/auggie.ts`
- Create: `packages/adapters/src/adapters/openhands.ts`
- Modify: `packages/adapters/src/adapters/index.ts`
- Modify: `packages/adapters/src/adapters/catalog.ts`
- Modify: `packages/adapters/src/adapters/stream-contracts.ts`
- Test: `packages/adapters/tests/goose-adapter.test.ts`
- Test: `packages/adapters/tests/amp-adapter.test.ts`
- Test: `packages/adapters/tests/auggie-adapter.test.ts`
- Test: `packages/adapters/tests/openhands-adapter.test.ts`

- [ ] **Step 1: Write failing command-construction tests** for Goose, Amp, Auggie, and OpenHands.
- [ ] **Step 2: Implement each text-mode adapter** through `HeadlessCliAgentAdapter`, keeping provider-specific auth and approval quirks in source/docs.
- [ ] **Step 3: Add catalog and stream-contract entries** for each adapter.
- [ ] **Step 4: Run focused adapter tests** and commit the adapters in small provider-scoped commits.

### Task 6: Surface, Docs, and Regression Verification

**Files:**
- Modify: `README.md`
- Modify: `packages/daemon/README.md`
- Modify: `AGENTS.md`
- Test: existing adapter, catalog, daemon dispatch contract, MCP golden coverage.

- [ ] **Step 1: Update adapter docs** with all new adapter notes and provider-native auth expectations.
- [ ] **Step 2: Run adapter and daemon focused tests** covering catalog, stream contracts, dispatch validation, and MCP tool golden output.
- [ ] **Step 3: Run package builds** for adapters and daemon.
- [ ] **Step 4: Commit docs and any golden updates** as `docs: document expanded agent adapter set`.
