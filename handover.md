# Harness Sessions

> To resume: find your phase below and open its File. To start a new phase: auto-increment Phase, pick a name, create `handover/phase-<N>-<name>.md`.

| Phase | Name | Status | File |
|-------|------|--------|------|
| 8 | spawn-improvement-run | complete | handover/phase-8-spawn-improvement-run.md |
| 9 | multi-harness | complete | handover/phase-9-multi-harness.md |
| 10 | token-tracking | active | handover/phase-10-token-tracking.md |
| 11 | github-hygiene | active | handover/phase-11-github-hygiene.md |
| 12 | agents-md | complete | handover/phase-12-agents-md.md |

```bash
ls handover/phase-*.md | sort
```

Each phase file has `phase:` and `status:` frontmatter. Parse them to build the index.
Status values: `planned` | `active` | `complete` | `blocked`
