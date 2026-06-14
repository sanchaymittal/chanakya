# Audit: Product Intent and OSS Readiness

- **Date**: 2026-06-14
- **Method**: Read-only audit of the `audit/01-intent-and-skill` branch. Claims were re-verified against the live source code and runtime behavior during this session, not from memory or commit messages. The review was conducted through an expert-lens office-hours and devex-review perspective.

## Verdict

cnk is worth open-sourcing.

- Engine/feature-completeness is high, ~85-90%.
- OSS-launch readiness is moderate, ~50%.
- The primary discriminator is distribution, not code. The core value is getting `cnk` embedded in other agents, which is a go-to-market motion, not a code problem.

## Intent

The key insight is that **cnk's showcase is being embedded inside another coding agent via the CLI.** The standalone CLI is the development and testing surface, not the primary pitch.

A host agent (like Claude Code, a Codex-based agent, etc.) shells out to `cnk run` or `cnk dispatch` to delegate a bounded task to a subagent. This is useful for getting a second opinion from a different model, a cross-provider review, or parallelizing implementation slices.

This is a correction from a previous view that cnk was a standalone tool. The MCP (Model Context Protocol) stdio shim, which exposed cnk's RPC surface to MCP-speaking parents, has been removed from the architecture. See `docs/audits/02-architecture.md` for details.

## Onboarding / Time to First "Hello, World"

The `README.md` quickstart previously led with a `cnk run --agent codex` example, which requires credentials and setup. This creates friction for new users.

The first run experience is now a credential-free call to the `mock` adapter, which is guaranteed to succeed and demonstrates the CLI's basic functionality.

```bash
cnk run --agent mock 'hello'
```

This command was verified to exit 0 with a clean terminal `done` envelope during this audit session.

## OSS Readiness Checklist

| Item | Status | Notes |
|---|---|---|
| `LICENSE` | Present | ISC License. |
| `README.md` | Strong | Clear, concise, and now features a credential-free first run. |
| `CONTRIBUTING.md` | Present | Standard contribution guidelines. |
| `CODE_OF_CONDUCT.md`| Added | Standard Contributor Covenant v2.1, added in this PR. |
| `SECURITY.md` | Present | Includes instructions for private reporting. |
| `PRIVACY.md` | Present | Details local data persistence. |
| Issue/PR Templates | Present | Standard templates for bugs and features exist. |
| CI Workflows | Present | Build, lint, and test workflows are in place. |
| `CHANGELOG.md` | Maintained | Appears to be kept up to date. |
| GitHub Topics | Live (10) | Topics are set on the repository. |
| GitHub Description | Live | Description is set, but contains a stale "MCP" reference. |
| `examples/` | Absent | No dedicated examples directory. |
| Demo GIF | Absent | The README calls for a hero GIF, which is not yet created. |
| Git Tags / Release | Absent | The repository has no public releases or version tags. |
| Starter Issues | Absent | No issues are flagged as `good first issue` or `help wanted`. |
| Repo Visibility | PRIVATE | The repository is not currently public. |

## What This PR Changes

This PR makes several changes to align the repository with the corrected product intent and improve OSS readiness:

- **`CODE_OF_CONDUCT.md`**: Added the Contributor Covenant v2.1.
- **`README.md`**:
    - Introduced the credential-free `cnk run --agent mock 'hello'` as the first quickstart example.
    - Scrubbed all references to the removed "MCP" component.
    - Added the "Use cnk inside a coding agent" section to clarify the primary use case.
- **`docs/launch.md`**:
    - Checked the boxes for adding GitHub topics and setting the description.
    - Scrubbed "MCP" references from the launch plan.
- **`.agents/skills/cnk-subagents/SKILL.md`**:
    - Rewrote the skill to remove hardcoded `--model` pins in favor of `--effort`-based routing.
    - Clarified that `cnk` is invoked via CLI, not an MCP server.
    - Added documentation for the `$CNK_CATALOG` runtime override mechanism.

## Go-Public Decision (Recommendation)

The decision to make the repository public and publish to `npm` is an irreversible, outward-facing action that should be taken by the project owner.

**Recommendation**: Execute the public launch *after* the following are addressed:
1. Create and embed the demo GIF in the `README.md`.
2. Create a small `examples/` directory with a few shell scripts.
3. Fix the `cnk --help` and `cnk --version` commands to print useful information instead of usage instructions.
4. Update the live GitHub repository description to remove the "MCP" reference.
5. Seed 8-12 starter issues (e.g., `good first issue`, `help wanted`, `adapter-request`).
6. Tag a `v0.1.0` release and `npm publish` the package.
7. Enable private vulnerability reporting in the repository settings.
8. Flip the repository from PRIVATE to PUBLIC.

## Deferred to Follow-up

The following items are out of scope for this audit and are deferred:
- Creating demo assets (GIF, videos).
- Creating the `examples/` directory.
- Fixing `cnk --help` / `cnk --version`.
- Updating the live GitHub description to remove the "MCP" reference.
- Publishing the package to npm and tagging a release.
- Seeding starter issues.
- Changing the repository visibility to public.
