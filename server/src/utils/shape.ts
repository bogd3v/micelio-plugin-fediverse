import type { z } from 'zod'

/**
 * `value` itself, typed by `schema`, for data that comes from outside the code: Strapi, the
 * database, the store.
 *
 * @remarks
 * The value is checked and handed back as it is: nothing is stripped, copied or converted, so a
 * `schema` must not transform. Only what it declares is checked.
 *
 * @param source - What the value is, for the error message.
 * @throws `TypeError` when the value does not have the shape. The message names the failing paths,
 * never a value.
 */
export function readAs<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  source: string
): z.output<Schema> {
  if (hasShape(schema, value)) return value
  const paths = schema
    .safeParse(value)
    .error?.issues.map((issue) => issue.path.join('.') || '(value)')
  throw new TypeError(`[fediverse] unexpected shape of ${source}: ${paths?.join(', ') ?? ''}`)
}

/**
 * Whether `value` has a function called `name`, for the services a library types as `any`.
 */
export function hasMethod<Name extends string>(
  value: unknown,
  name: Name
): value is Record<Name, (...args: unknown[]) => unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    name in value &&
    typeof Reflect.get(value, name) === 'function'
  )
}

/** Whether `value` is an object with properties to read: not `null`, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasShape<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown
): value is z.output<Schema> {
  return schema.safeParse(value).success
}
