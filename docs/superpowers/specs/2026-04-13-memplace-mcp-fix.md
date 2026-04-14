# Design Spec: MemPalace Enablement & MCP Verification

## 1. Overview
The project currently faces a Python version incompatibility (3.14) that prevents MemPalace from functioning. Additionally, verification of the custom MCP (Model Context Protocol) server is required to ensure reliable agent communication.

## 2. Environment Setup (Python 3.12)
- **Goal**: Establish a compatible Python environment for MemPalace.
- **Action**: Delete existing `.venv` and recreate it using Python 3.12.12.
- **Packages**:
    - `mempalace`: Primary memory tool.
    - `graphify`: Codebase indexing tool (already used by the project).

## 3. Configuration Updates
### 3.1 MemPalace
- **File**: `mempalace.yaml`
- **Change**: Update `PreCompress` hook command path.
- **New Path**: `/Users/sanchaymittal/.claude/plugins/marketplaces/mempalace/hooks/mempal_precompact_hook.sh`

### 3.2 Workspace Rules
- **File**: `GEMINI.md`
- **Change**: Enforce use of `./.venv/bin/python` for all Python tasks.

## 4. MCP Verification Strategy
- **Mechanism**: The `ChanakayMCPServer` (in `src/runtime/mcp-server.ts`) uses a `StreamableHTTPServerTransport`.
- **Validation**: 
    1. Start the server on a random port.
    2. Send a `POST` request to `/mcp` with `mcp-session-id` header.
    3. Payload: `{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}`.
    4. Assert: Status 200 and a list containing `read_file`, `write_file`, and `register_task`.

## 5. Success Criteria
1. `python3 --version` inside `.venv` reports `3.12.x`.
2. `mempalace mine .` completes without errors.
3. MCP verification script returns success.
