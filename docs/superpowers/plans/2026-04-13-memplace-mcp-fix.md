# MemPalace Enablement & MCP Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable MemPalace by migrating to Python 3.12 and verify the ChanakayMCPServer functionality.

**Architecture:** Recreate the virtual environment with a compatible Python version, update project configurations, and implement a direct HTTP-based verification for the MCP server.

**Tech Stack:** Python 3.12, Node.js, TypeScript, @modelcontextprotocol/sdk.

---

### Task 1: Environment Migration (Python 3.12)

**Files:**
- Modify: `.venv/` (Recreate)

- [ ] **Step 1: Delete existing venv**
Run: `rm -rf .venv`

- [ ] **Step 2: Recreate venv with Python 3.12**
Run: `python3.12 -m venv .venv`

- [ ] **Step 3: Verify Python version**
Run: `./.venv/bin/python --version`
Expected: `Python 3.12.12`

- [ ] **Step 4: Install MemPalace and dependencies**
Run: `./.venv/bin/pip install mempalace graphify`

- [ ] **Step 5: Verify mempalace installation**
Run: `./.venv/bin/python -c "import mempalace; print('success')"`
Expected: `success`

---

### Task 2: Configuration Updates

**Files:**
- Modify: `mempalace.yaml`
- Modify: `GEMINI.md`

- [ ] **Step 1: Update mempalace.yaml hook path**
Change `/absolute/path/to/mempalace/hooks/mempal_precompact_hook.sh` to `/Users/sanchaymittal/.claude/plugins/marketplaces/mempalace/hooks/mempal_precompact_hook.sh`.

- [ ] **Step 2: Update GEMINI.md rules**
Update the graphify rule and add a mempalace rule.

```markdown
## graphify & mempalace

This project uses Python 3.12 for memory and indexing.

Rules:
- ALWAYS use `./.venv/bin/python` for Python commands.
- After modifying code, rebuild the graph: `./.venv/bin/python -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"`
- To index memory: `./.venv/bin/mempalace mine .`
```

- [ ] **Step 3: Commit configuration changes**
Run: `git add mempalace.yaml GEMINI.md && git commit -m "chore: update python environment rules and mempalace hooks"`

---

### Task 3: MCP Verification Script

**Files:**
- Create: `tests/verify-mcp.ts`

- [ ] **Step 1: Create verification script**

```typescript
import { ChanakayMCPServer } from '../src/runtime/mcp-server'
import { ToolRegistry } from '../src/runtime/tool-registry'
import { Sandbox } from '../src/runtime/sandbox'
import { Session } from '../src/runtime/session'
import http from 'http'

async function verify() {
  const runId = 'verify-run'
  const sandbox = await Sandbox.create(runId, 'verify-task')
  const session = new Session(runId, 'verify-task')
  const toolset = ToolRegistry.assemble(sandbox, session)
  const server = new ChanakayMCPServer(toolset, session)

  const { port, url } = await server.start()
  console.log(`Server started at ${url}`)

  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    params: {}
  })

  const req = http.request({
    hostname: '127.0.0.1',
    port,
    path: '/mcp',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'mcp-session-id': 'test-session'
    }
  }, (res) => {
    let data = ''
    res.on('data', chunk => data += chunk)
    res.on('end', () => {
      const response = JSON.parse(data)
      const tools = response.result.tools.map((t: any) => t.name)
      console.log('Registered tools:', tools)
      
      const required = ['read_file', 'write_file', 'task_complete']
      const missing = required.filter(t => !tools.includes(t))
      
      if (missing.length === 0) {
        console.log('Verification SUCCESS')
        process.exit(0)
      } else {
        console.error('Verification FAILED - missing tools:', missing)
        process.exit(1)
      }
    })
  })

  req.on('error', (e) => {
    console.error('Request failed:', e)
    process.exit(1)
  })

  req.write(payload)
  req.end()
}

verify().catch(console.error)
```

- [ ] **Step 2: Run verification script**
Run: `npx tsx tests/verify-mcp.ts`
Expected: `Verification SUCCESS`

- [ ] **Step 3: Commit test script**
Run: `git add tests/verify-mcp.ts && git commit -m "test: add MCP server verification script"`

---

### Task 4: Memory Initialization

- [ ] **Step 1: Initialize mempalace**
Run: `./.venv/bin/mempalace init .`

- [ ] **Step 2: Mine project files**
Run: `./.venv/bin/mempalace mine .`
