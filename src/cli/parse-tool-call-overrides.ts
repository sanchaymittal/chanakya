/**
 * Parses and validates the --tool-call-timeout-overrides JSON flag value.
 *
 * Accepts a raw JSON string from the CLI, validates that it is a JSON object,
 * and that every value is a finite positive number. Throws an Error with a
 * descriptive message on any validation failure; callers are responsible for
 * catching, printing, and calling process.exit(1).
 *
 * Both the `run` and `spawn-agent` CLI handlers delegate to this function so
 * the validation logic is defined exactly once.
 */
export function parseToolCallOverrides(raw: string): Record<string, number> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(
      `Error: --tool-call-timeout-overrides must be a valid JSON object (e.g. '{"Bash":300}')`,
    )
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Error: --tool-call-timeout-overrides must be a valid JSON object (e.g. '{"Bash":300}')`,
    )
  }

  // Per-value validation: each value must be a finite positive number.
  // String values ("300") and negative or zero values silently fall back
  // to the base default in dispatch-one-task, making bugs invisible to
  // the operator. Reject them here with a clear message naming the offending
  // key and value so the operator can fix the flag immediately.
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
      throw new Error(
        `Error: --tool-call-timeout-overrides: invalid value for "${key}": ${JSON.stringify(val)} (must be a positive number)`,
      )
    }
  }

  return parsed as Record<string, number>
}
