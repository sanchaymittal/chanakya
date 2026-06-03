# Contributing

CNK is a daemon-first TypeScript workspace. Keep changes small, tested, and
aligned with the existing package boundaries.

## Setup

```bash
npm install
npm run build
npm test
```

Use Bun >= 1.3 for daemon/TUI work and Node >= 20 for the CLI wrapper and MCP
shim.

## Where Changes Go

- New adapter: `packages/adapters/src/adapters/<name>.ts`, registered in
  `packages/adapters/src/adapters/index.ts`.
- Model routing: `packages/adapters/src/adapters/catalog.ts`.
- Daemon, CLI, MCP, and TUI changes: `packages/daemon/src/`.
- Event protocol and stores: `packages/event/src/event-protocol/`.
- Runtime paths, daemon lifecycle, and locks: `packages/runtime/src/`.

Do not add cross-package relative imports. Use workspace package names.

## Tests

Tests live next to source under `packages/<pkg>/tests/` and run with Vitest.
For catalog changes, update `docs/model-catalog.md`; the adapter tests verify
that the doc table matches the catalog renderer.

Useful focused commands:

```bash
npm run test --workspace @sanchaymittal/cnk-adapters -- model-catalog.test.ts
npm run test --workspace @sanchaymittal/cnk-daemon
npm run build
```

## Pull Requests

- Branch names: `feat/<short>`, `fix/<short>`, `docs/<short>`,
  `chore/<short>`, or another conventional type from the PR lint workflow.
- PR titles use Conventional Commits, for example `docs: polish launch README`.
- Include tests or explain why the change is documentation-only.
- Do not push directly to `main`.

## Agent Notes

`AGENTS.md` is the source of repo-specific instructions for coding agents.
Follow it before making code or documentation changes.
