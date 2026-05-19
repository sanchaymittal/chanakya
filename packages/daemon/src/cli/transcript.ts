import { formatTranscriptJson, formatTranscriptText, readTranscript } from '../transcript.js'

export interface TranscriptCliOptions {
  writeOut?: (s: string) => void
  writeErr?: (s: string) => void
}

export async function runTranscriptCli(argv: string[], opts: TranscriptCliOptions = {}): Promise<number> {
  const writeOut = opts.writeOut ?? ((s) => process.stdout.write(s))
  const writeErr = opts.writeErr ?? ((s) => process.stderr.write(s))
  const json = argv.includes('--json')
  const subagentId = argv.find((arg) => !arg.startsWith('--'))
  if (!subagentId) {
    writeErr('usage: cnk transcript <subagentId> [--json]\n')
    return 1
  }
  try {
    const transcript = readTranscript(subagentId)
    writeOut((json ? formatTranscriptJson(transcript) : formatTranscriptText(transcript)) + '\n')
    return 0
  } catch (err) {
    writeErr(`cnk transcript failed: ${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
}
