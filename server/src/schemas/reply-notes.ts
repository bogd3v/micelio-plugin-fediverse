import { z } from 'zod'

const approvalStatus = z.enum(['PENDING', 'APPROVED', 'REJECTED']).nullish()

/** A comment of the comments plugin, as far as federating a reply needs it. */
export const replyCommentSchema = z.object({
  id: z.number(),
  documentId: z.string(),
  content: z.string(),
  /** `true` when the author is an admin user (the plugin sets it on a moderator's reply). */
  isAdminComment: z.boolean().nullish(),
  removed: z.boolean().nullish(),
  blocked: z.boolean().nullish(),
  /** Set on every comment under a blocked comment (`blockCommentThread`). */
  blockedThread: z.boolean().nullish(),
  approvalStatus,
  /** The `Note` id once the reply has been federated; stays set after a `Delete`. Not the public `fediverseUri`. */
  fediverseNoteUri: z.string().nullish(),
  /** Whether the note was last retracted with a `Delete`. */
  fediverseNoteRetracted: z.boolean().nullish(),
  /** `api::article.article:<documentId>`. */
  related: z.string().nullish(),
  createdAt: z.string(),
  updatedAt: z.string().nullish(),
  /** The comment it answers, with what a federated reply needs to know of it. */
  threadOf: z
    .object({
      fediverseUri: z.string().nullish(),
      fediverseActorHandle: z.string().nullish(),
      authorId: z.string().nullish(),
      removed: z.boolean().nullish(),
      blocked: z.boolean().nullish(),
      blockedThread: z.boolean().nullish(),
      approvalStatus,
    })
    .nullish(),
  /** The id of the admin user who wrote it, as the comments plugin stores it. */
  authorId: z.string().nullish(),
})
