/** The federation state kept for each article. */

import type { z } from 'zod'

import type { federatedArticleRowSchema } from '../schemas/federated-articles'

/** What the last activity sent for an article ended as: its type, or `failed` when delivery threw. */
export type FederatedArticleStatus = 'created' | 'updated' | 'deleted' | 'failed'

/** The ActivityPub activity types sent for an article. */
export type FederatedActivityType = 'Create' | 'Update' | 'Delete'

/** A row of `plugin::fediverse.federated-article`. */
export type FederatedArticleRow = z.infer<typeof federatedArticleRowSchema>
