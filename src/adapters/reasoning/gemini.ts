import https from 'https'
import type { ReasoningProvider } from '../../types/provider'

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent'

export class GeminiReasoningProvider implements ReasoningProvider {
  name = 'gemini'
  private apiKey: string

  constructor(apiKey?: string) {
    this.apiKey = apiKey ?? process.env['GEMINI_API_KEY'] ?? ''
    if (!this.apiKey) throw new Error('GEMINI_API_KEY not set')
  }

  async complete(prompt: string, system?: string): Promise<string> {
    const body = JSON.stringify({
      system_instruction: system ? { parts: [{ text: system }] } : undefined,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    })

    return new Promise((resolve, reject) => {
      const url = `${GEMINI_API_URL}?key=${this.apiKey}`
      const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      }

      const req = https.request(url, options, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            const text = data?.candidates?.[0]?.content?.parts?.[0]?.text
            if (!text) reject(new Error(`Gemini returned no text: ${JSON.stringify(data)}`))
            else resolve(text as string)
          } catch (e) {
            reject(e)
          }
        })
      })

      req.on('error', reject)
      req.write(body)
      req.end()
    })
  }
}
