# Available Coding Agents

Load this skill before calling `register_task` with `agent` + `model` fields,
to pick the right agent and model for a task.

## Agents + Models

| Agent       | Model                      | Description            |
|-------------|----------------------------|------------------------|
| gemini      | gemini-2.5-flash (default) | Fast, low cost         |
| gemini      | gemini-2.5-pro             | More capable           |
| claude-code | claude-haiku-4-5-20251001  | Fastest, cheapest      |
| claude-code | claude-sonnet-4-6 (default)| Balanced               |
| claude-code | claude-opus-4-6            | Most capable           |

## Before spawning — check availability

```bash
# Is agent installed?
which gemini
which claude

# Check gemini quota (free-tier may exhaust silently)
gemini -p "hi" 2>&1 | grep -i quota

# List available gemini models
gemini models list

# List available claude models
claude models
```

## On unavailability

If the chosen agent/model is unavailable → **stop immediately and report the error to the user**.
Do NOT fallback silently. The user decides what to do next.

## How to request a specific agent/model

Pass `agent` and `model` to `register_task`:

```json
{ "name": "my-task", "intent": "...", "agent": "gemini", "model": "gemini-2.5-pro" }
```

Omit `model` to use the agent's default.
