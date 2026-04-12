import type { TaskSpec, ContextPacket, WorkOutput } from './artifacts'

export interface ReasoningProvider {
  name: string
  complete(prompt: string, system?: string): Promise<string>
}

export interface CLIAdapter {
  name: string
  available(): Promise<boolean>
  execute(task: TaskSpec, context: ContextPacket, workdir: string): Promise<WorkOutput>
}
