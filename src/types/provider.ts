export interface ReasoningProvider {
  name: string
  complete(prompt: string, system?: string): Promise<string>
}
