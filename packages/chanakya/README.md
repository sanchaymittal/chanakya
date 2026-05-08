# @sanchaymittal/chanakya

Umbrella package for the chanakya agentic OS. The current product is
**cnk**. cnk presently ships only a CLI/daemon (no programmatic API), so
this package is a name-pin only — `index.js` exports an empty object.

When cnk grows a programmatic API, this package will re-export it. Until
then, depend on `@sanchaymittal/cnk` directly for the CLI binary, or use
the MCP shim (`cnk serve`).

See [`../cnk/README.md`](../cnk/README.md) for the full surface.
