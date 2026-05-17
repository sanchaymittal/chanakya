# @sanchaymittal/cnk-runtime

Bun runtime, daemon boot, and transport helpers for `chanakya`.

## What it owns

- daemon startup and readiness checks
- singleton lock acquisition
- `cnkd.json` lifecycle
- UDS client/server transport
- Bun process spawning helpers

## Use it when

- code needs to boot or heal the daemon
- code needs to connect to the daemon socket
- code needs low-level process or transport helpers

## Do not put here

- provider adapter logic
- TUI state or rendering
- burn accounting or skill routing
- high-level dispatch policy

## Public surface

- `ensureDaemonRunning()`
- `spawnBunDetached()`
- `UdsClient`
- `singletonLockDir()`
- daemon lock and state helpers
