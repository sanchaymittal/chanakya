# Session Handover — Phase 11: github-hygiene
updated: 2026-04-15
phase: 11
status: active
last_completed: phase file created
next_task: brainstorm → spec → plan → dispatch
active_prs: none
active_runs: none
resume: |
  Phase 11: enforce structured branch names + PR titles/descriptions,
  auto-delete branches on merge. Copy .github structure from obra/superpowers.
  Steps: brainstorm → write spec → write impl plan → dispatch via chanakya-harness.

context: |
  Goal: enforce GitHub hygiene across chanakya repo.

  Deliverables:
  1. .github/PULL_REQUEST_TEMPLATE.md — structured PR description (adapted from obra/superpowers)
  2. .github/ISSUE_TEMPLATE/ — bug_report.md, feature_request.md, config.yml (adapted)
  3. .github/workflows/pr-lint.yml — GH Actions: enforce branch name pattern + PR title convention
  4. Repo setting: delete_branch_on_merge=true (via `gh repo edit`)

  Branch naming convention: chanakya/phase<N><name>/<type>-<short_desc>
    e.g. chanakya/phase11github-hygiene/feat-add-pr-template
  PR title convention: conventional commits
    e.g. feat(github-hygiene): add PR template and branch lint workflow

  Reference: https://github.com/obra/superpowers/tree/main/.github
  - PR template already fetched — strong opinionated template with problem/change/alternatives sections
  - Issue templates: bug_report.md, feature_request.md, platform_support.md, config.yml

  Repo current state:
  - delete_branch_on_merge: false (needs enabling)
  - No .github dir exists yet
  - Branch pattern observed: chanakya/feature/phase-based-multi-harness, chanakya/feature/phase-N-*

  Architecture principle: MCP tools = dumb primitives. Domain logic in harness prompt.
  Main branch is clean. Phase 10 (token-tracking) active but not started.
