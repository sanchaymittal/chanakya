# @sanchaymittal/cnk-notify

CLI shim for `kind=exec` notification delivery.

## What it owns

- the `cnk-notify` executable
- exec-hook wiring for terminal event delivery
- the minimal CLI surface for push notifications

## Use it when

- a dispatch wants a shell hook instead of a file target
- a terminal event should be pushed into an external process

## Do not put here

- daemon boot
- event protocol definitions
- TUI state or rendering
- adapter logic

## Why it exists

`notify` is intentionally small. It is the executable hook surface that sits
on top of the event system for `kind=exec` delivery.
