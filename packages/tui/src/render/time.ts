export function humanizeSeconds(secs: number): string {
  const n = Math.max(0, Math.floor(secs))
  if (n < 60) return `${n}s`
  if (n < 3600) {
    const m = Math.floor(n / 60)
    const s = n % 60
    return `${m}m${s}s`
  }
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  return `${h}h${m}m`
}
