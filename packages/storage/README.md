# @sanchaymittal/cnk-storage

JSONL append-only stores and projections for `chanakya`.

## What it owns

- JSONL store implementations
- subagent, sequence, and pid projections
- compaction and snapshot lifecycle
- storage helpers for daemon state

## Use it when

- code needs durable local state
- code needs to project JSONL into queryable in-memory state
- code needs snapshot or compaction logic

## Do not put here

- event protocol definitions
- daemon boot or transport
- adapter logic
- UI or frontend code

## Why it exists

`storage` is the persistence seam. It keeps the append-only store mechanics
in one place so the daemon and event layers do not need to know how JSONL is
materialized.
