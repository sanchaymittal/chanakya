/**
 * Rolling in-memory buffer that retains only the most recent `maxBytes` of data.
 * Used to bound stdout/stderr memory regardless of sub-agent verbosity.
 * Older chunks are dropped once the retained size would exceed the cap.
 */
export class RollingBuffer {
  private chunks: Buffer[] = []
  private totalBytes = 0
  readonly maxBytes: number

  constructor(maxBytes: number = 1024 * 1024 /* 1 MB */) {
    this.maxBytes = maxBytes
  }

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.totalBytes += chunk.length
    // Drop oldest chunks until we are within the cap.
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const dropped = this.chunks.shift()!
      this.totalBytes -= dropped.length
    }
  }

  concat(): Buffer {
    return Buffer.concat(this.chunks)
  }

  get length(): number {
    return this.totalBytes
  }
}
