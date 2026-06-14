# cnk Launch Plan

cnk should not be made public or submitted to Trendshift until the repo has a
clear first screen, a fast first run, and visible proof that cross-agent
subagents work.

## Positioning

Primary line:

> cnk lets any coding agent call another coding agent as an ephemeral subagent.

GitHub description:

> Dispatch Codex, Claude Code, Antigravity CLI, OpenCode, Aider, Cursor Agent, and
> more as ephemeral subagents via CLI, with normalized events,
> transcripts, usage, and push completion.

Launch title:

> Show HN: cnk lets Claude Code, Codex, Antigravity, and OpenCode call each other as subagents

Avoid leading with "agentic OS" in launch copy. It is fine as an internal
architecture phrase, but the public hook should be the visible behavior.

## Demo Assets

Record before public launch:

1. Hero GIF, 15 seconds:
   - parent shell runs `cnk run --agent codex --model gpt-5.5 --format summary`
   - subagent returns a useful review or implementation summary
   - end on the clean result, not raw JSON

2. Terminal walkthrough, 60-75 seconds:
   - dispatch two bounded tasks to different adapters
   - open `cnk` TUI and show LiveTail
   - show push terminal delivery
   - run `cnk transcript <id>` and `cnk usage --runId <id>`

3. Narrated walkthrough, 2-5 minutes:
   - local preview install
   - first subagent run
   - embedding cnk in a coding agent via the CLI
   - how `--effort` maps through `docs/model-catalog.md`

Use a real task, not Hello World. Good demo prompt:

```text
Review this diff for correctness regressions. Return findings first, then one
minimal fix plan.
```

## Prelaunch Checklist

- [ ] Record and embed the hero GIF in `README.md`.
- [ ] Record the 60-75 second terminal walkthrough.
- [x] Decide packaging path: single self-contained npm package
      (`@sanchaymittal/cnk`) that bundles its internal workspace libraries.
- [x] Replace local-preview install with the public install command.
- [x] Add GitHub topics: `ai-agent`, `ai-coding-assistant`, `mcp`,
      `developer-tools`, `cli`, `typescript`, `multi-agent`,
      `agent-orchestration`, `coding-agents`, `subagents`.
- [x] Set GitHub description to the launch description above.
- [ ] Add a social preview image.
- [ ] Enable GitHub private vulnerability reporting.
- [ ] Tag `v0.1.0`.
- [ ] Create 8-12 starter issues: adapter requests, docs tasks, good-first
      issues, reliability tracking, and launch feedback.
- [ ] Make the repo public only after README, demo, install, and metadata are
      ready.
- [ ] Submit the repository to Trendshift after the public launch wave starts.

## Launch Sequence

1. Publish the single package `@sanchaymittal/cnk`. It bundles the internal
   `cnk-adapters`, `cnk-runtime`, `cnk-storage`, `cnk-event`, and `cnk-client`
   workspace libraries via `bundledDependencies`, so no other
   `@sanchaymittal/cnk-*` package is published. Build first, then publish:
   `npm install && npm run build && npm publish --workspace @sanchaymittal/cnk`.
   The `prepack`/`postpack` hooks stage and clean the bundled libraries
   automatically.
2. Make the repo public.
3. Post the demo clip on X/LinkedIn.
4. Submit Show HN.
5. Share in relevant coding-agent, MCP, and open-source communities.
6. Publish a follow-up post 48 hours later with a real multi-agent debugging or
   review story.

## Risks

- Private repo, no topics, and no demo assets produce no discovery momentum.
- Install friction can erase interest before the first successful run.
- A table of blocked adapters without framing can make cnk look unreliable.
- The category is crowded; cnk must present itself as connective tissue, not
  another coding agent.
