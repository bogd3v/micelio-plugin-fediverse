/** Pure logic of the plugin page: what to say about a diagnostic, a follower, a failure. */

import { z } from 'zod'

const checkSchema = z.object({
  id: z.string(),
  /** `null` for a figure that is not a pass or a fail. */
  ok: z.boolean().nullable(),
  /** The failing condition, when `ok` is false. */
  code: z.string().nullable(),
  value: z.union([z.string(), z.number()]).nullable(),
})

const followerSchema = z.object({
  documentId: z.string(),
  handle: z.string().nullable(),
  name: z.string().nullable(),
  since: z.string(),
  blocked: z.boolean(),
  unreachableSince: z.string().nullable(),
})

const failureSchema = z.object({
  articleDocumentId: z.string(),
  title: z.string().nullable(),
  lastActivityType: z.enum(['Create', 'Update', 'Delete']).nullable(),
  lastActivityAt: z.string().nullable(),
  attempts: z.number().nullable(),
  lastError: z.string().nullable(),
})

/** One diagnostic, as `GET /fediverse-panel/diagnostics` answers. */
export type Check = z.infer<typeof checkSchema>

/** A row of the followers table. */
export type Follower = z.infer<typeof followerSchema>

/** A failed delivery. */
export type Failure = z.infer<typeof failureSchema>

/** What `GET /fediverse-panel/diagnostics` answers. */
export const checksSchema = z.object({ checks: z.array(checkSchema) })

/** What `GET /fediverse-panel/followers` answers. */
export const followersSchema = z.object({ followers: z.array(followerSchema) })

/** What `GET /fediverse-panel/failures` answers. */
export const failuresSchema = z.object({ failures: z.array(failureSchema) })

/** What `POST /fediverse-panel/failures/:documentId/retry` answers, as the page reads it. */
export const retryResultSchema = z.object({
  activity: z.enum(['Create', 'Update', 'Delete']),
  queued: z.number(),
})

/** The message id of a diagnostic's name. */
export function checkLabelId(check: Check): string {
  return `fediverse.page.check.${check.id}`
}

/** The message id of the text that tells how to fix a failing diagnostic, or `null` if it passes. */
export function fixMessageId(check: Check): string | null {
  return check.ok === false && check.code ? `fediverse.page.fix.${check.code}` : null
}

/**
 * How a figure is shown: the backend by its description, anything else as it is.
 *
 * @returns A message id to translate, or the plain text to show.
 */
export function checkValue(check: Check): { messageId: string } | { text: string } | null {
  if (check.value === null || check.value === undefined) return null
  if (check.id === 'backend') return { messageId: `fediverse.page.backend.${check.value}` }
  return { text: String(check.value) }
}

/** The badge of a follower: blocked beats unreachable beats active. */
export function followerStatus(row: Follower): 'blocked' | 'unreachable' | 'active' {
  if (row.blocked) return 'blocked'
  return row.unreachableSince ? 'unreachable' : 'active'
}

/** What a follower is called: the handle, else the name, else a dash. */
export function followerLabel(row: Follower): string {
  return row.handle ?? row.name ?? '—'
}

/** The title of a failed article, or the message that says it is gone. */
export function failureTitle(row: Failure): { text: string } | { messageId: string } {
  return row.title ? { text: row.title } : { messageId: 'fediverse.page.failures.deleted' }
}
