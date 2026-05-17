# @sanchaymittal/cnk-harness

Policy helpers for subagent execution in `chanakya`.

## What it owns

- skill manifest shaping and intent prelude injection
- burn accounting and cost summaries
- native-route selection policy
- usage aggregation from cnk and provider session logs

## Use it when

- code needs to decide relay vs native route
- code needs to attach skill context to a dispatched intent
- code needs burn or usage reporting

## Do not put here

- provider adapters
- daemon boot or transport
- JSONL storage internals
- UI code

## Why it exists

`harness` is the policy seam between dispatch and the provider/backend
mechanics. It keeps cross-cutting rules in one place instead of spreading
them across the daemon and the frontends.
