import Anthropic from '@anthropic-ai/sdk'
import type { ReasoningProvider } from '../../types/provider'

export class AnthropicProvider implements ReasoningProvider {
  name = 'anthropic'
  private client: Anthropic

  constructor(apiKey?: string) {
    this.client = new Anthropic({ apiKey: apiKey ?? process.env['ANTHROPIC_API_KEY'] })
  }

  async complete(prompt: string, system?: string): Promise<string> {
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: prompt }]

    const response = await this.client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8192,
      system: system ?? 'You are a helpful AI assistant.',
      messages,
    })

    const block = response.content[0]
    if (block.type !== 'text') {
      throw new Error(`Unexpected content type: ${block.type}`)
    }
    return block.text
  }
}
