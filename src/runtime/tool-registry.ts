import { readFile } from '../tools/read-file'
import { writeFile } from '../tools/write-file'
import { runCommand } from '../tools/run-command'
import { gitDiff } from '../tools/git-diff'
import { graphifyQuery } from '../tools/graphify-query'
import { taskComplete } from '../tools/task-complete'
import type { ToolEntry } from './tool-set'
import { ToolSet } from './tool-set'
import type { Sandbox } from './sandbox'
import type { Session } from './session'
import { makeRegisterTask } from '../tools/register-task'
import { taskFailed } from '../tools/task-failed'
import { makeGetTaskStatus } from '../tools/get-task-status'
import { makeGetTaskResult } from '../tools/get-task-result'
import { makeGetRunGraph } from '../tools/get-run-graph'
import { sessionRead } from '../tools/session-read'
import { makeReportTokens } from '../tools/report-tokens'
import { makeClaimTask } from '../tools/claim-task'
import type { RunBus } from './run-bus'
import type { TaskGraph } from './task-graph'

const CORE_TOOL_DEFINITIONS: Map<string, ToolEntry> = new Map(<[string, ToolEntry][]>[
  ['read_file', {
    fn: readFile,
    definition: {
      name: 'read_file',
      description: 'Read the contents of a file inside the sandbox worktree',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from the worktree root' },
        },
        required: ['path'],
      },
    },
  }],
  ['write_file', {
    fn: writeFile,
    definition: {
      name: 'write_file',
      description: 'Write content to a file inside the sandbox worktree',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from the worktree root' },
          content: { type: 'string', description: 'File content to write' },
        },
        required: ['path', 'content'],
      },
    },
  }],
  ['run_command', {
    fn: runCommand,
    definition: {
      name: 'run_command',
      description: 'Run a shell command inside the sandbox worktree',
      inputSchema: {
        type: 'object',
        properties: {
          cmd: { type: 'string', description: 'Shell command to run' },
        },
        required: ['cmd'],
      },
    },
  }],
  ['git_diff', {
    fn: gitDiff,
    definition: {
      name: 'git_diff',
      description: 'Get a unified diff of all uncommitted changes in the sandbox',
      inputSchema: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  }],
  ['graphify_query', {
    fn: graphifyQuery,
    definition: {
      name: 'graphify_query',
      description: 'Query the project knowledge graph for context about files or concepts',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Natural language question about the codebase' },
          files: { type: 'string', description: 'JSON array of file paths, e.g. ["src/foo.ts","src/bar.ts"]' },
        },
        required: ['question'],
      },
    },
  }],
  ['task_complete', {
    fn: taskComplete,
    definition: {
      name: 'task_complete',
      description: 'Signal that the task is complete. MUST be called when done.',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Summary of what was done' },
        },
        required: ['summary'],
      },
    },
  }],
])

export class ToolRegistry {

  static assemble(sandbox: Sandbox, session: Session): ToolSet {
    const ctx = { sandboxRoot: sandbox.root, session }
    const tools = new Map<string, ToolEntry>(CORE_TOOL_DEFINITIONS)
    return new ToolSet(tools, ctx)
  }

  static assembleWithCoordination(
    sandbox: Sandbox,
    session: Session,
    bus: RunBus,
    graph: TaskGraph,
    runId: string
  ): ToolSet {
    const ctx = { sandboxRoot: sandbox.root, session }

    const tools = new Map<string, ToolEntry>([
      ...CORE_TOOL_DEFINITIONS.entries(),
      // --- Phase 5 coordination tools ---
      ['register_task', { fn: makeRegisterTask(bus, graph, runId), definition: { name: 'register_task', description: 'Register a new subtask in the DAG. Returns { taskId, name }.', inputSchema: { type: 'object', properties: { spec: { type: 'object', description: 'TaskSpec: { name, intent, scope?, agent?, model?, effort? (low|medium|high|xhigh|max), intentCategory? (coding|reasoning|reviewing|text|image), constraints? ({ maxInputPricePerM?, maxOutputPricePerM?, minContextWindow? }), publishMode? (pr|none, default none) }' }, dependsOn: { type: 'array', description: 'Task names or IDs this depends on' } }, required: ['spec'] } } }],
      ['task_failed', { fn: taskFailed, definition: { name: 'task_failed', description: 'Signal this task has failed.', inputSchema: { type: 'object', properties: { reason: { type: 'string', description: 'Why the task failed' } }, required: ['reason'] } } }],
      ['get_task_status', { fn: makeGetTaskStatus(runId), definition: { name: 'get_task_status', description: 'Get current status of a task', inputSchema: { type: 'object', properties: { nameOrId: { type: 'string', description: 'Task name or ID' } }, required: ['nameOrId'] } } }],
      ['get_task_result', { fn: makeGetTaskResult(runId), definition: { name: 'get_task_result', description: 'Get diff and summary of a completed task', inputSchema: { type: 'object', properties: { nameOrId: { type: 'string', description: 'Task name or ID' } }, required: ['nameOrId'] } } }],
      ['get_run_graph', { fn: makeGetRunGraph(runId), definition: { name: 'get_run_graph', description: 'Get the full DAG of all tasks in this run', inputSchema: { type: 'object', properties: {}, required: [] } } }],
      ['session_read', { fn: sessionRead, definition: { name: 'session_read', description: "Read another agent's session events", inputSchema: { type: 'object', properties: { sessionId: { type: 'string', description: 'Session ID (runId:taskId)' } }, required: ['sessionId'] } } }],
      ['report_tokens', { fn: makeReportTokens(runId), definition: { name: 'report_tokens', description: 'Record token usage for the harness orchestrator session. Call after a run completes.', inputSchema: { type: 'object', properties: { input_tokens: { type: 'number', description: 'Input tokens consumed' }, output_tokens: { type: 'number', description: 'Output tokens generated' }, cached_tokens: { type: 'number', description: 'Cached tokens read (optional, defaults to 0)' } }, required: ['input_tokens', 'output_tokens'] } } }],
      ['claim_task', { fn: makeClaimTask(bus, graph), definition: { name: 'claim_task', description: 'Atomically claim a ready task (ready→running). Returns { ok: true, taskId } on success or { ok: false, reason, taskId } if already claimed or unknown.', inputSchema: { type: 'object', properties: { taskId: { type: 'string', description: 'Task ID to claim' } }, required: ['taskId'] } } }],
    ])

    return new ToolSet(tools, ctx)
  }
}
