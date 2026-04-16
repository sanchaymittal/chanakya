---
name: session-init
description: Initialize an antigravity-cli session — activate communication modes, load handover context
trigger: /session-init
---

## Session Initialization

### Step 1: Communication

- Activate caveman ultra mode immediately: invoke Skill tool with skill `caveman:caveman` and args `ultra`
- Activate chanakya harness discipline immediately: invoke Skill tool with skill `chanakya`

### Step 2: Effort

Use maximum thinking effort for all tasks in this session.

### Step 3: Load Context

Read `handover.md` for current session state and next task.

Then read relevant memory files (check MEMORY.md index).

### Step 4: Pre-flight

Run:
```bash
chmod +x ~/.nvm/versions/node/v24.13.0/bin/ag
ag status
```

If sidecar not running: start Antigravity.app first.

### Notes

- Chanakya binary: `node /Users/sanchaymittal/github/chanakya/dist/cli/index.js`
- Rebuild chanakya if src changed: `cd /Users/sanchaymittal/github/chanakya && npm run build`
- ag binary may need chmod after npm link: `chmod +x ~/.nvm/versions/node/v24.13.0/bin/ag`
