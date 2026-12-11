/** The moderator's replies that federate as `Note`s. */

import type { z } from 'zod'

import type { replyCommentSchema } from '../schemas/reply-notes'

/** A comment of the comments plugin, as far as federating a reply needs it. */
export type ReplyComment = z.infer<typeof replyCommentSchema>

/** Where a reply goes: the remote note it answers and the remote author it is addressed to. */
export interface ReplyTarget {
  /** Id of the remote `Note` the reply answers (`inReplyTo`). */
  parentUri: string
  /** Actor id of the remote author of that note (`to`). */
  remoteAuthorId: string
  /** Their `@user@host`, when known, for the `Mention`. */
  remoteAuthorHandle: string | null
  /** The article page the reply links to. */
  articleUrl: URL
  /** `false` when the remote author is blocked on this site: the reply then goes to the followers only. */
  deliverToAuthor: boolean
}
