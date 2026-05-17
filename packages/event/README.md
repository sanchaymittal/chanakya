# @sanchaymittal/cnk-event

Canonical event protocol and delivery helpers for `chanakya`.

## What it owns

- CE envelope shapes
- event append/read helpers
- broker and transient subscription delivery
- HMAC/signing helpers
- CESQL parser/evaluator for subscription filters

## Use it when

- code needs to write or read terminal subagent events
- code needs to deliver notify targets
- code needs event filtering or signing

## Do not put here

- daemon boot or socket lifecycle
- provider adapter logic
- TUI rendering
- burn accounting policy

## Why it exists

`event` is the durable event seam. It keeps the protocol, delivery, and
filtering logic together so the rest of the workspace can treat events as a
stable contract.
