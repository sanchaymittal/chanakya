# @sanchaymittal/cnk-adapters

Provider adapters and canonical model catalog for `chanakya`.

## What it owns

- provider-specific adapter implementations
- canonical model catalog and routing metadata
- adapter capability checks
- adapter-specific event translation helpers

## Use it when

- code needs to run a provider backend
- code needs to list or resolve models
- code needs adapter-specific capability checks

## Do not put here

- daemon boot or transport
- TUI/frontend logic
- storage projections
- burn accounting or skill propagation

## Why it exists

This package is the provider seam. It keeps model lists, routing rules, and
adapter behavior in one place so `cnk`, `cnkcli`, and future frontends do not
drift apart.
