# How to make any CLI coding tool work as a chanakya sub-agent

Chanakya can orchestrate any command-line interface (CLI) tool as a sub-agent, enabling it to participate in complex, multi-agent workflows. This document outlines the minimum requirements for a CLI tool to integrate with Chanakya, details the agent spawning process, and provides guidance on integrating your custom tools.

## Minimum Requirements for a Chanakya Sub-Agent

For a CLI tool to function as a Chanakya sub-agent, it must adhere to the following normative requirements:

*   **Non-interactive invocation (Required):** The CLI must accept a prompt or task as an argument or via standard input and execute without requiring further user interaction. It should exit cleanly upon completion.
*   **Working Directory (Required):** The CLI must respect a working directory flag (e.g., `--dir` or `--cwd`) to operate within a specified sandbox environment, or reliably operate from its current process working directory.
*   **Completion Signal (Required - One of the following):**
    *   **MCP Client:** The CLI must be able to connect to a provided Chanakya Multi-Agent Communication Protocol (MCP) HTTP URL and signal task completion using the `task_complete` tool.
    *   **One-shot Exit:** The CLI can simply run to completion and exit cleanly. In this mode, Chanakya treats a successful process exit as task completion.
*   **Model Selection (Required - One of the following):**
    *   **Model Flag:** The CLI must accept a `--model` or `-m` flag to specify which underlying model to use for its operation (e.g., `mycli --model gemini-1.5-pro`).
    *   **Fixed Default Model:** The CLI can have a fixed default model, in which case the model flag is not strictly necessary but recommended for flexibility.

**Nice-to-Have Features (improves observability but not strictly required):**

*   `--format json`: Support for structured output, typically JSON, for easier parsing by Chanakya.
*   **Token Usage Reporting:** Mechanisms to report token consumption (e.g., via `stderr` or a log file) for accurate cost tracking.
*   **Permission-Bypass Flag:** A flag to bypass interactive permission prompts in automated runs, enabling seamless execution within the Chanakya sandbox.

## How Chanakya Spawns a Sub-Agent

Chanakya manages sub-agent execution through a structured spawning process:

1.  **Worktree Sandbox Creation:** Chanakya creates an isolated `git worktree` environment for the sub-agent to operate within. This ensures that the agent's actions do not interfere with the main project repository until explicitly integrated.
2.  **MCP HTTP Server Initiation:** A Multi-Agent Communication Protocol (MCP) HTTP server is started on a random, ephemeral port. This server acts as the communication backbone, allowing the sub-agent to interact with Chanakya (e.g., reporting task status, calling tools).
3.  **Agent Bootstrap (Optional):** If the agent requires specific configuration files or setup within its sandbox, Chanakya can call an `agent.bootstrap(sandboxRoot)` method. This allows the agent to write necessary config files (e.g., `.myagent/config.json`) to the sandbox before execution.
4.  **CLI Invocation:** Chanakya calls `agent.start(sessionId, mcpUrl, intent, workdir)`. This executes the sub-agent's CLI command, providing it with the session ID, the MCP server's URL, the task intent, and the designated working directory within the sandbox.
5.  **Task Execution:** The sub-agent performs its work within the sandbox. It can write files, execute commands, and use the MCP client to interact with Chanakya.
6.  **Completion and Teardown:** The sub-agent either calls `task_complete` via the MCP to signal its success (for long-running or complex tasks) or simply exits cleanly (for one-shot tasks). Chanakya detects this completion (or failure) and subsequently tears down the worktree sandbox.

## Integrating Your CLI Tool

There are two primary paths for integrating your CLI tool as a Chanakya sub-agent:

### Path A: Built-in Adapter (For Contributors to Chanakya)

If your CLI tool is intended to be a core, built-in part of the Chanakya ecosystem (e.g., a new language agent or a foundational utility), you should implement a dedicated adapter within the Chanakya source code.

*   **When to use:** When the tool requires deep integration, custom logic for spawning, or is meant for broad use across Chanakya users.
*   **Implementation:** Create a new `<name>-agent.ts` file within the `src/agents/` directory. This file will implement the `CodingAgent` interface, providing specific logic for how Chanakya should interact with your CLI.
*   **Reference:** The `src/adapters/gemini-adapter.ts` and `src/agents/gemini-agent.ts` files serve as canonical examples for how to create a built-in adapter.

### Path B: Config-Driven (For End Users and Custom Tools - *Coming in Layer 2 / PR B*)

For end-users wishing to integrate their own custom CLI tools without modifying Chanakya's source code, a configuration-driven approach is planned. This will allow you to define your sub-agent's behavior via a simple JSON configuration file.

*   **When to use:** For personal CLI tools, internal company scripts, or any tool that doesn't require a built-in adapter.
*   **Schema (Proposed for Layer 2):**
    ```json
    {
      "agents": [
        {
          "name": "my-agent",
          "cli": "mycli",
          "defaultModel": "mycli/default",
          "spawnTemplate": ["run", "-m", "{model}", "--dir", "{workdir}", "--format", "json", "{prompt}"],
          "bootstrap": {
            "configPath": ".myagent/config.json",
            "mcpKey": "mcpServers.chanakya",
            "mcpValue": { "httpUrl": "{mcpUrl}/mcp", "trust": true }
          },
          "rulesFile": "MYAGENT.md",
          "checkAvailable": "which mycli",
          "listModels": "mycli models",
          "oneShot": true,
          "checkQuota": null
        }
      ]
    }
    ```
    This configuration will be stored in `~/.chanakya/agents.json`.

## Worked Example: Integrating 'mycoder' CLI

Let's walk through integrating a hypothetical CLI tool called `mycoder`. Imagine `mycoder` is a code generation tool installed via `brew install mycoder`, and it supports commands like `mycoder run --dir <d> --model <m> --json "<prompt>"`.

### Adapter Class Skeleton (Path A - For Chanakya Contributors)

If you were to create a built-in adapter for `mycoder`, the `src/agents/mycoder-agent.ts` might look something like this:

```typescript
import { CodingAgent } from '../types/agent';
import { runCommand } from '../util/run-command'; // Assuming a utility for running external commands

export class MyCoderAgent implements CodingAgent {
  readonly name = 'mycoder';
  readonly description = 'A hypothetical code generation CLI tool.';
  readonly models = [{ id: 'mycoder/default', description: 'Default MyCoder model' }]; // Or dynamically load

  async spawn(
    sessionId: string,
    mcpUrl: string,
    intent: string,
    workdir: string,
    modelId: string,
  ): Promise<void> {
    // Construct the command to run mycoder
    const command = `mycoder run --dir ${workdir} --model ${modelId} --json "${intent}"`;
    
    // Execute the command
    // In a real adapter, you'd handle stdout/stderr, error codes, and MCP communication
    await runCommand(command, { cwd: workdir }); 
    
    // For one-shot agents, success is implied by clean exit.
    // For MCP-enabled agents, you would call MCP tools here.
  }

  async listModels(): Promise<ModelEntry[]> {
    // Dynamically list models if supported by the CLI
    const { stdout } = await runCommand('mycoder models');
    return stdout.split('\n').filter(Boolean).map(line => ({ id: line, description: '' }));
  }

  async checkAvailable(): Promise<boolean> {
    const { exitCode } = await runCommand('which mycoder');
    return exitCode === 0;
  }

  // Other CodingAgent methods like checkQuota, etc.
}
```

### Config-Driven Skeleton (Path B - For End Users - *Future*)

For end-users, you would create an entry in `~/.chanakya/agents.json` like this:

```json
{
  "agents": [
    {
      "name": "mycoder-cli",
      "cli": "mycoder",
      "defaultModel": "mycoder/default",
      "spawnTemplate": ["run", "-m", "{model}", "--dir", "{workdir}", "--json", "{prompt}"],
      "rulesFile": "MYCODER.md",
      "checkAvailable": "which mycoder",
      "listModels": "mycoder models",
      "oneShot": true
    }
  ]
}
```

## Testing Your Integration

After setting up your CLI tool or configuration, verify its integration with Chanakya using these steps:

1.  **Check Listing:**
    ```bash
    chanakya list | grep mycoder
    ```
    This should display your agent in the list of available agents.
2.  **Probe Availability:**
    ```bash
    chanakya agent probe mycoder
    ```
    This command should return information about your agent's availability and detected models.
3.  **Perform a Smoke Run:**
    ```bash
    chanakya run --agent mycoder "write 'hello world' to /tmp/mycoder-output.txt"
    ```
    This will attempt to run your `mycoder` agent with a simple prompt. Verify that `/tmp/mycoder-output.txt` is created with the expected content within the worktree sandbox.
4.  **Monitor Tool Events:** If your agent uses MCP, you can monitor the tool events to ensure it's communicating correctly.

## Troubleshooting Common Issues

*   **CLI Not in PATH:** Ensure your CLI tool (`mycoder` in the example) is installed and accessible in the system's `PATH` environment variable where Chanakya is run.
*   **MCP Configuration Errors:** Double-check the `mcpKey` and `mcpValue` settings in your `~/.chanakya/agents.json` if your agent uses MCP. Ensure the `mcpUrl` token is correctly substituted.
*   **Agent Exits Without `task_complete`:** If your agent is not marked as `oneShot: true` and exits without explicitly calling `task_complete` via MCP, Chanakya will consider the task to have failed.
*   **Incorrect `spawnTemplate`:** Review your `spawnTemplate` in `~/.chanakya/agents.json` to ensure it correctly constructs the command-line arguments for your agent, including proper token substitution for `{model}`, `{workdir}`, and `{prompt}`.
*   **Permissions:** Ensure the agent has necessary permissions to write files or execute commands within its sandbox.
