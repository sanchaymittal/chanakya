# Domain Docs

`chanakya` is a single-context repository.

Read these files first when working on architecture or diagnosis:

- `CONTEXT.md`
- `AGENTS.md`
- `docs/adr/` when architectural decisions exist or are added later

Rules for using the domain docs:

- Treat `CONTEXT.md` as the stable domain glossary.
- Treat `docs/adr/` as the record of architectural decisions.
- Add new terms to `CONTEXT.md` when a concept becomes load-bearing.
- Add an ADR when a decision needs to prevent future re-litigation.
- Prefer the repo's existing vocabulary over inventing new module names.
