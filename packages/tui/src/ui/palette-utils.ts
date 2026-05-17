export function fit(text: string, width: number): string {
  if (width <= 0) return ''
  if (text.length > width) return text.slice(0, Math.max(0, width - 1)) + '…'
  return text
}

export function measurePaletteWidth(lines: string[], minWidth = 24, maxWidth = 70): number {
  const widest = lines.reduce((max, line) => Math.max(max, line.length), 0)
  return Math.max(minWidth, Math.min(maxWidth, widest))
}
