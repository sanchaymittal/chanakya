# @sanchaymittal/cnk-client

Shared daemon client SDK for `chanakya` frontends.

## What it owns

- the thin typed wrapper over daemon RPC
- `dispatch` and `cancel` convenience methods
- request/response shapes used by frontends

## Use it when

- a frontend needs to talk to the daemon
- a CLI/TUI/MCP surface wants a small, stable SDK
- you want one place for daemon call ergonomics

## Do not put here

- daemon boot or socket healing
- transport implementation details
- adapter logic
- UI rendering

## Why it exists

`runtime` owns how to start and reach the daemon. `client` owns how
frontends call it. The overlap is intentional and shallow: `client` should
stay a façade, not grow into a second runtime.
