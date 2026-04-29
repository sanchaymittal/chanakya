/**
 * Returns a Commander coercion function that validates the input against a
 * fixed set of string literals and exits with a descriptive error on mismatch.
 *
 * Usage:
 *   .option('--effort <tier>', 'desc', parseEnum(VALID_EFFORTS, '--effort'))
 *
 * The returned function is typed so Commander infers the option value as T.
 */
export function parseEnum<T extends string>(values: readonly T[], name: string) {
  return (input: string): T => {
    if (!values.includes(input as T)) {
      console.error(`Invalid ${name}: ${input}. Expected one of: ${values.join(', ')}`)
      process.exit(1)
    }
    return input as T
  }
}
