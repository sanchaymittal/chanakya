export interface ToolDefinition {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required: string[]
  }
}

export type ToolHandler = (input: Record<string, unknown>) => Promise<string>

export class ToolRegistry {
  private _defs: ToolDefinition[] = []
  private _handlers = new Map<string, ToolHandler>()

  register(def: ToolDefinition, handler: ToolHandler): void {
    if (this._handlers.has(def.name)) {
      throw new Error(`tool already registered: ${def.name}`)
    }
    this._defs.push(def)
    this._handlers.set(def.name, handler)
  }

  has(name: string): boolean {
    return this._handlers.has(name)
  }

  list(): ToolDefinition[] {
    return [...this._defs]
  }

  async dispatch(name: string, input: Record<string, unknown>): Promise<string> {
    const handler = this._handlers.get(name)
    if (!handler) throw new Error(`unknown tool: ${name}`)
    return handler(input)
  }
}
