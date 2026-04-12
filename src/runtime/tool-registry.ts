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

export class ToolRegistry {
  static assemble(sandbox: Sandbox, session: Session): ToolSet {
    const ctx = { sandboxRoot: sandbox.root, session }

    const tools = new Map<string, ToolEntry>([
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

    return new ToolSet(tools, ctx)
  }
}
