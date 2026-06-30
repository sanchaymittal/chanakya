const TOKEN_RE = /\{\{([A-Za-z0-9_-]+)\}\}/g
const UNRESOLVED_RE = /\{\{([^}]+)\}\}/

export function renderIntent(template: string, vars: Record<string, string>): string {
  const rendered = template.replace(TOKEN_RE, (token, key: string) => {
    return Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : token
  })
  const unresolved = UNRESOLVED_RE.exec(rendered)
  if (unresolved) {
    throw new Error(`unresolved intent template token: ${unresolved[1]}`)
  }
  return rendered
}
