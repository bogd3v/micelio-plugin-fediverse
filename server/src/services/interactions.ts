import type { Core } from '@strapi/strapi'
import { z } from 'zod'

import { INTERACTION_UID } from '../constants/uids'
import type { InteractionInput, InteractionType } from '../types/interactions'
import { firstRow } from '../utils/first-row'
import { readAs } from '../utils/shape'
import { listFollowers } from './followers'
import { inSite, resolveSite, siteRowId } from './sites'

const rowSchema = z.object({ id: z.number(), documentId: z.string() })
const rowsSchema = z.array(rowSchema)
const existingSchema = z.object({ documentId: z.string() }).nullish()

// The article is referenced by documentId rather than a relation: articles are
// draft-and-publish + localized, so a relation would point at one specific
// row and could be orphaned every time the article is re-published.
function query(strapi: Core.Strapi) {
  return strapi.db.query(INTERACTION_UID)
}

/**
 * Strapi has no composite unique constraint, and its `unique: true` is only a
 * Document Service validation — it creates no database index, so `db.query`
 * (used here) can insert duplicates. (type, actor, article) is folded into one
 * key that the deduplication below is built on.
 */
function interactionKey(type: InteractionType, actorId: string, documentId: string): string {
  return `${type}|${actorId}|${documentId}`
}

/**
 * Scoped to a site (the last argument, the default site when omitted). Idempotent: a repeated Like/Announce from the same actor is `exists`, never
 * a second row. With no unique index to lean on, concurrent deliveries of the
 * same activity are settled after the insert: only the oldest row for the key
 * survives, so exactly one remains even across several Strapi processes.
 */
export async function recordInteraction(
  strapi: Core.Strapi,
  input: InteractionInput,
  siteId?: string
): Promise<'created' | 'exists'> {
  const site = await resolveSite(strapi, siteId)
  const key = interactionKey(input.type, input.actorId, input.articleDocumentId)
  if (await query(strapi).findOne({ where: { ...inSite(site), interactionKey: key } })) {
    return 'exists'
  }

  const inserted: unknown = await query(strapi).create({
    data: {
      type: input.type,
      actorId: input.actorId,
      handle: input.handle ?? null,
      articleDocumentId: input.articleDocumentId,
      interactionKey: key,
      site: await siteRowId(strapi, site),
    },
  })
  const created = readAs(rowSchema, inserted, 'a created interaction')

  // Keep the oldest row and drop every other one, not just our own: on
  // Postgres a lower id can commit after a higher one, so each writer must
  // also clean up rows it didn't insert for the set to converge to one.
  const found = await query(strapi).findMany({
    where: { ...inSite(site), interactionKey: key },
    orderBy: { id: 'asc' },
  })
  const rows = readAs(rowsSchema, found, 'the rows of an interaction')
  for (const duplicate of rows.slice(1)) {
    await query(strapi).delete({ where: { documentId: duplicate.documentId } })
  }
  return firstRow(rows).id === created.id ? 'created' : 'exists'
}

/**
 * Removes an actor's like or boost of an article, on `Undo(Like)` or
 * `Undo(Announce)`.
 *
 * @returns `false` when there was nothing to remove.
 */
export async function removeInteraction(
  strapi: Core.Strapi,
  input: Omit<InteractionInput, 'handle'>,
  siteId?: string
): Promise<boolean> {
  const site = await resolveSite(strapi, siteId)
  const key = interactionKey(input.type, input.actorId, input.articleDocumentId)
  const found: unknown = await query(strapi).findOne({
    where: { ...inSite(site), interactionKey: key },
  })
  const existing = readAs(existingSchema, found, 'the interaction to remove')
  if (!existing) return false

  await query(strapi).delete({ where: { documentId: existing.documentId } })
  return true
}

/**
 * Aggregate counts only. Interactions from actors an admin has blocked don't
 * count, including ones recorded before the block.
 */
export async function countInteractions(
  strapi: Core.Strapi,
  articleDocumentId: string,
  siteId?: string
): Promise<{ likes: number; boosts: number }> {
  const site = await resolveSite(strapi, siteId)
  const blocked = (await listFollowers(strapi, { blocked: true, site })).map((f) => f.actorId)
  const count = (type: InteractionType) =>
    query(strapi).count({
      where: {
        ...inSite(site),
        type,
        articleDocumentId,
        ...(blocked.length ? { actorId: { $notIn: blocked } } : {}),
      },
    })

  const [likes, boosts] = await Promise.all([count('like'), count('boost')])
  return { likes, boosts }
}

export default (): {
  recordInteraction: typeof recordInteraction
  removeInteraction: typeof removeInteraction
  countInteractions: typeof countInteractions
} => ({
  recordInteraction,
  removeInteraction,
  countInteractions,
})
