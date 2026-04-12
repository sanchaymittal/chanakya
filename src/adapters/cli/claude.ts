import { execSync, spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { CLIAdapter } from '../../types/provider'
import type { TaskSpec, ContextPacket, WorkOutput } from '../../types/artifacts'

export class ClaudeCLIAdapter implements CLIAdapter {
  name = 'claude'

  async available(): Promise<boolean> {
    try {
      execSync('which claude', { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  async execute(task: TaskSpec, context: ContextPacket, workdir: string): Promise<WorkOutput> {
    const contextFile = path.join(workdir, '.chanakya-context.md')
    fs.writeFileSync(contextFile, this._buildContextMd(task, context), 'utf8')

    const prompt = `You are an implementer agent. Read the context file at ${contextFile} and implement the task described there. Focus on the intent and acceptance criteria. Output a summary of what you did.`

    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      const errChunks: Buffer[] = []

      const proc = spawn('claude', ['-p', prompt], {
        cwd: workdir,
        env: { ...process.env },
      })

      proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
      proc.stderr.on('data', (chunk: Buffer) => errChunks.push(chunk))

      proc.on('close', (code) => {
        const stdout = Buffer.concat(chunks).toString('utf8').trim()
        const stderr = Buffer.concat(errChunks).toString('utf8').trim()

        if (code !== 0) {
          resolve({
            status: 'failure',
            summary: `claude exited with code ${code}. stderr: ${stderr}`,
            artifacts: [],
          })
        } else {
          resolve({
            status: 'success',
            summary: stdout.slice(0, 500),
            artifacts: [contextFile],
          })
        }
      })

      proc.on('error', (err) => {
        resolve({
          status: 'failure',
          summary: `Failed to spawn claude: ${err.message}`,
          artifacts: [],
        })
      })
    })
  }

  private _buildContextMd(task: TaskSpec, context: ContextPacket): string {
    return `# Chanakya Task Context

## Task Intent
${task.intent}

## Acceptance Criteria
${task.acceptanceCriteria.map(c => `- ${c}`).join('\n')}

## Files to Modify
${task.files.map(f => `- ${f}`).join('\n')}

## Token Budget
${context.tokenBudget}

## Codebase Context (Graphify)
\`\`\`json
${JSON.stringify(context.graphifySubgraph, null, 2)}
\`\`\`

## Recent Run History
\`\`\`json
${JSON.stringify(context.mempalaceContext, null, 2)}
\`\`\`
`
  }
}
