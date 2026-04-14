# Harness Sessions

> To resume: discover phases by scanning the directory and open its File. To start a new phase: auto-increment Phase, pick a name, create `handover/phase-<N>-<name>.md`.

```bash
ls handover/phase-*.md | sort
```

Each phase file has `phase:` and `status:` frontmatter. Parse them to build the index.
Status values: `planned` | `active` | `complete` | `blocked`
