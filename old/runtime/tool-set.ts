import type { ToolFn, MCPToolDefinition, ToolContext } from '../tools/index'

export interface ToolEntry {
  fn: ToolFn
  definition: MCPToolDefinition
}

export class ToolSet {
  private _tools: Map<string, ToolEntry>
  private _ctx: ToolContext

  constructor(tools: Map<string, ToolEntry>, ctx: ToolContext) {
    this._tools = tools
    this._ctx = ctx
  }

  definitions(): MCPToolDefinition[] {
    return Array.from(this._tools.values()).map(e => e.definition)
  }

  async execute(name: string, input: unknown): Promise<string> {
    const entry = this._tools.get(name)
    if (!entry) throw new Error(`Unknown tool: ${name}`)
    return entry.fn(input, this._ctx)
  }
}
