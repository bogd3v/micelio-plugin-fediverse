import { z } from 'zod'

/** A row of `plugin::fediverse.federated-article`, as `db.query` reads it. */
export const federatedArticleRowSchema = z.object({
  id: z.number(),
  documentId: z.string(),
  articleDocumentId: z.string(),
  /** What the last activity sent ended as: its type, or `failed` when delivery threw. */
  status: z.enum(['created', 'updated', 'deleted', 'failed']),
  /** When the current `Create` was sent; `null` for a row migrated from the old store key. */
  createSentAt: z.string().nullable(),
  lastActivityAt: z.string().nullable(),
  lastActivityType: z.enum(['Create', 'Update', 'Delete']).nullable(),
  /** Delivery attempts of the last activity. */
  attempts: z.number().nullable(),
  /** The sanitized reason the last delivery failed, `null` when it did not. */
  lastError: z.string().nullable(),
})
