/**
 * `value`, such as an element read by its index; throws, failing the test, when it is missing.
 * What a test reads next is then typed as present without asserting it.
 */
export function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('the test expected a value here')
  return value
}
