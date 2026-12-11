import type { Core } from '@strapi/strapi'
import { z } from 'zod'

import { ARTICLE_UID, COMMENT_UID, INTERACTION_UID, SITE_UID } from '../constants/uids'
import type { ArticleStats, RankingOptions, RankingPage } from '../types/stats'
import { getDefaultLocale } from './articles'
import { listFollowers } from './followers'
import { resolveSite } from './sites'
import { readAs } from '../utils/shape'

/** Comments point at their article as `api::article.article:<documentId>`. */
const RELATED_PREFIX = `${ARTICLE_UID}:`

/** Most documentIds `GET /api/fediverse/articles/stats` accepts in one request; more is a 400. */
export const BATCH_MAX_IDS = 50
/** Ranking page size when the request gives none or an invalid one. */
export const RANKING_DEFAULT_PAGE_SIZE = 6
/** Largest ranking page size; a larger request is capped, not rejected. */
export const RANKING_MAX_PAGE_SIZE = 50
/** Shortest ranking `search` that filters; a shorter one is ignored. */
export const RANKING_SEARCH_MIN_LENGTH = 3

/** Largest ranking `page`; a larger one is clamped to it, so the offset stays small. */
export const RANKING_MAX_PAGE = 10_000
/** Longest ranking `search`, `category` or `tag` in UTF-16 code units (`String.length`); a longer one is a 400. */
export const RANKING_TEXT_MAX_LENGTH = 200

type Knex = Core.Strapi['db']['connection']
// A row is `unknown` here: what a query answers is checked where it is read.
type QueryBuilder = ReturnType<typeof tableOf>

/** The join table of the `site` relation, as Strapi's database metadata describes it. */
const siteRelationSchema = z.object({
  joinTable: z.object({
    name: z.string(),
    joinColumn: z.object({ name: z.string() }),
    inverseJoinColumn: z.object({ name: z.string() }),
  }),
})

// The rows of the raw queries. The counters come as numbers or strings, by the database.
const statusRowsSchema = z.array(z.object({ status: z.string(), replies: z.unknown().optional() }))
const titleRowsSchema = z.array(z.object({ documentId: z.string(), title: z.string().nullish() }))
const publishedRowsSchema = z.array(z.object({ document_id: z.string() }))
const interactionRowsSchema = z.array(
  z.object({
    document_id: z.string().nullable(),
    likes: z.unknown().optional(),
    boosts: z.unknown().optional(),
  })
)
const replyRowsSchema = z.array(
  z.object({ document_id: z.string().nullable(), replies: z.unknown().optional() })
)
const totalRowsSchema = z.array(z.object({ total: z.union([z.string(), z.number()]).optional() }))
const rankedRowsSchema = z.array(
  z.object({
    document_id: z.string(),
    likes: z.unknown().optional(),
    boosts: z.unknown().optional(),
    replies: z.unknown().optional(),
  })
)

const tableOf = (knex: Knex, table: string) => knex<Record<string, unknown>>(table)

interface Model {
  table: string
  column: (attribute: string) => string
}

function model(strapi: Core.Strapi, uid: string): Model {
  const metadata = strapi.db.metadata.get(uid)
  return {
    table: metadata.tableName,
    column: (attribute) => {
      const found = metadata.attributes[attribute]
      const column = found && 'columnName' in found ? found.columnName : undefined
      if (!column) throw new Error(`fediverse stats: ${uid} has no column for ${attribute}`)
      return column
    },
  }
}

async function blockedActorIds(strapi: Core.Strapi, site: string): Promise<string[]> {
  return (await listFollowers(strapi, { blocked: true, site })).map((follower) => follower.actorId)
}

/**
 * Limits a raw query on the interactions table to one site's rows, through the link table of the
 * `site` relation (a raw query cannot use the `where` of `db.query`).
 */
function onlySite(strapi: Core.Strapi, query: QueryBuilder, site: string): void {
  const knex = strapi.db.connection
  const link = readAs(
    siteRelationSchema,
    strapi.db.metadata.get(INTERACTION_UID).attributes.site,
    'the site relation of the interactions'
  ).joinTable
  const siteModel = model(strapi, SITE_UID)
  query.whereIn(
    'id',
    knex(link.name)
      .select(link.joinColumn.name)
      .whereIn(
        link.inverseJoinColumn.name,
        knex(siteModel.table).select('id').where(siteModel.column('documentId'), site)
      )
  )
}

/**
 * Likes and boosts per article documentId (`document_id`, `likes`, `boosts`).
 * Interactions from blocked actors don't count, as in `countInteractions`.
 */
function interactionCounts(
  strapi: Core.Strapi,
  site: string,
  blocked: string[],
  documentIds?: string[]
): QueryBuilder {
  const knex = strapi.db.connection
  const interaction = model(strapi, INTERACTION_UID)
  const documentId = interaction.column('articleDocumentId')
  const type = interaction.column('type')

  const query = tableOf(knex, interaction.table)
  query
    .select(`${documentId} as document_id`)
    .select(knex.raw('SUM(CASE WHEN ?? = ? THEN 1 ELSE 0 END) as likes', [type, 'like']))
    .select(knex.raw('SUM(CASE WHEN ?? = ? THEN 1 ELSE 0 END) as boosts', [type, 'boost']))
    .groupBy(documentId)
  onlySite(strapi, query, site)
  if (blocked.length > 0) query.whereNotIn(interaction.column('actorId'), blocked)
  if (documentIds) query.whereIn(documentId, documentIds)
  return query
}

/**
 * Fediverse replies per article documentId (`document_id`, `replies`): approved
 * comments with a `fediverseUri` (set on every reply, unlike the actor handle,
 * which is null when it could not be resolved) that were not removed or blocked,
 * and whose author is not a blocked actor.
 */
function replyCounts(strapi: Core.Strapi, blocked: string[], documentIds?: string[]): QueryBuilder {
  const knex = strapi.db.connection
  const comment = model(strapi, COMMENT_UID)
  const related = comment.column('related')

  const query = tableOf(knex, comment.table)
  query
    .select(knex.raw('SUBSTR(??, ?) as document_id', [related, RELATED_PREFIX.length + 1]))
    .count({ replies: '*' })
    .where(comment.column('approvalStatus'), 'APPROVED')
    .whereNotNull(comment.column('fediverseUri'))
    // Block bodies: a callback that returns the builder would look like one that returns a promise.
    .where((q) => {
      q.whereNull(comment.column('removed')).orWhere(comment.column('removed'), false)
    })
    .where((q) => {
      q.whereNull(comment.column('blocked')).orWhere(comment.column('blocked'), false)
    })
    // Grouped by the column itself: Postgres would treat two parameterized
    // SUBSTR() calls in SELECT and GROUP BY as different expressions.
    .groupBy(related)
  if (blocked.length > 0) query.whereNotIn(comment.column('authorId'), blocked)
  if (documentIds) {
    query.whereIn(
      related,
      documentIds.map((id) => `${RELATED_PREFIX}${id}`)
    )
  } else {
    query.where(related, 'like', `${RELATED_PREFIX}%`)
  }
  return query
}

/**
 * Fediverse replies to one article that a moderator has approved or has yet to review,
 * under the same rules as `replyCounts`: not removed or blocked, author not a blocked actor.
 */
export async function replyCountsByStatus(
  strapi: Core.Strapi,
  documentId: string,
  siteId?: string
): Promise<{ approved: number; pending: number }> {
  const comment = model(strapi, COMMENT_UID)
  const status = comment.column('approvalStatus')
  const blocked = await blockedActorIds(strapi, await resolveSite(strapi, siteId))

  const query = strapi.db
    .connection(comment.table)
    .select(`${status} as status`)
    .count({ replies: '*' })
    .where(comment.column('related'), `${RELATED_PREFIX}${documentId}`)
    .whereIn(status, ['APPROVED', 'PENDING'])
    .whereNotNull(comment.column('fediverseUri'))
    // Block bodies: a callback that returns the builder would look like one that returns a promise.
    .where((q) => {
      q.whereNull(comment.column('removed')).orWhere(comment.column('removed'), false)
    })
    .where((q) => {
      q.whereNull(comment.column('blocked')).orWhere(comment.column('blocked'), false)
    })
    .groupBy(status)
  if (blocked.length > 0) query.whereNotIn(comment.column('authorId'), blocked)

  const counts = { approved: 0, pending: 0 }
  const rows: unknown = await query
  for (const row of readAs(statusRowsSchema, rows, 'the reply counts by status')) {
    if (row.status === 'APPROVED') counts.approved = toNumber(row.replies)
    if (row.status === 'PENDING') counts.pending = toNumber(row.replies)
  }
  return counts
}

/** Published article rows (one per document) in `locale`. */
function publishedArticles(strapi: Core.Strapi, locale: string): QueryBuilder {
  const article = model(strapi, ARTICLE_UID)
  return tableOf(strapi.db.connection, `${article.table} as article`)
    .whereNotNull(`article.${article.column('publishedAt')}`)
    .where(`article.${article.column('locale')}`, locale)
}

const toNumber = (value: unknown) => Number(value ?? 0)

/**
 * documentIds of the articles published in `locale` that match the filters.
 * `$containsi` is a LIKE without escaping, so rows that only matched the
 * search through `%` or `_` are dropped, as in the article search service.
 */
async function filteredDocumentIds(
  strapi: Core.Strapi,
  locale: string,
  { category, tag, search }: Pick<RankingOptions, 'category' | 'tag' | 'search'>
): Promise<string[]> {
  const found = await strapi.db.query(ARTICLE_UID).findMany({
    select: ['documentId', 'title'],
    where: {
      locale,
      publishedAt: { $notNull: true },
      ...(category ? { category: { slug: { $eq: category } } } : {}),
      ...(tag ? { tags: { slug: { $eq: tag } } } : {}),
      ...(search ? { title: { $containsi: search } } : {}),
    },
  })
  const rows = readAs(titleRowsSchema, found, 'the filtered articles')

  const term = search?.toLocaleLowerCase()
  return [
    ...new Set(
      rows
        .filter((row) => !term || (row.title ?? '').toLocaleLowerCase().includes(term))
        .map((row) => row.documentId)
    ),
  ]
}

/**
 * Counts for several articles at once, keyed by documentId. Only articles
 * published in the default locale are included; any other id is left out, so
 * the response never confirms that an unpublished article exists.
 */
export async function statsForArticles(
  strapi: Core.Strapi,
  documentIds: string[],
  siteId?: string
): Promise<Record<string, ArticleStats>> {
  const site = await resolveSite(strapi, siteId)
  const ids = [...new Set(documentIds)]
  if (ids.length === 0) return {}

  const article = model(strapi, ARTICLE_UID)
  const locale = await getDefaultLocale(strapi)
  const blocked = await blockedActorIds(strapi, site)

  const answers: unknown[] = await Promise.all([
    publishedArticles(strapi, locale)
      .whereIn(`article.${article.column('documentId')}`, ids)
      .select(`article.${article.column('documentId')} as document_id`),
    interactionCounts(strapi, site, blocked, ids),
    replyCounts(strapi, blocked, ids),
  ])
  const [published, interactions, replies] = answers

  const result: Record<string, ArticleStats> = {}
  for (const row of readAs(publishedRowsSchema, published, 'the published articles')) {
    result[row.document_id] = { likes: 0, boosts: 0, replies: 0 }
  }
  for (const row of readAs(interactionRowsSchema, interactions, 'the interaction counts')) {
    const entry = result[String(row.document_id)]
    if (!entry) continue
    entry.likes = toNumber(row.likes)
    entry.boosts = toNumber(row.boosts)
  }
  for (const row of readAs(replyRowsSchema, replies, 'the reply counts')) {
    const entry = result[String(row.document_id)]
    if (entry) entry.replies = toNumber(row.replies)
  }
  return result
}

/**
 * Published articles in `locale` ordered by likes + boosts + replies, newest
 * first on ties. Articles without interactions come last, so paging covers the
 * whole blog. One aggregate query per page, whatever the number of articles.
 * `category`, `tag` and `search` narrow the list before ranking, so pages stay
 * consistent with the blog filters.
 */
export async function rankArticles(
  strapi: Core.Strapi,
  { page, pageSize, locale, category, tag, search }: RankingOptions,
  siteId?: string
): Promise<RankingPage> {
  const site = await resolveSite(strapi, siteId)
  const knex = strapi.db.connection
  const article = model(strapi, ARTICLE_UID)
  const resolvedLocale = locale || (await getDefaultLocale(strapi))
  const blocked = await blockedActorIds(strapi, site)
  const filtered = Boolean(category || tag || search)
  const matching = filtered
    ? await filteredDocumentIds(strapi, resolvedLocale, { category, tag, search })
    : []
  const articles = () => {
    const query = publishedArticles(strapi, resolvedLocale)
    if (filtered) query.whereIn(`article.${article.column('documentId')}`, matching)
    return query
  }

  const documentId = `article.${article.column('documentId')}`
  const likes = 'COALESCE(interactions.likes, 0)'
  const boosts = 'COALESCE(interactions.boosts, 0)'
  const replies = 'COALESCE(replies.replies, 0)'

  const answers: unknown[] = await Promise.all([
    articles()
      .leftJoin(
        interactionCounts(strapi, site, blocked).as('interactions'),
        'interactions.document_id',
        documentId
      )
      .leftJoin(replyCounts(strapi, blocked).as('replies'), 'replies.document_id', documentId)
      .select(`${documentId} as document_id`)
      .select(knex.raw(`${likes} as likes`))
      .select(knex.raw(`${boosts} as boosts`))
      .select(knex.raw(`${replies} as replies`))
      .orderByRaw(`${likes} + ${boosts} + ${replies} DESC`)
      .orderBy(`article.${article.column('publishedAt')}`, 'desc')
      .orderBy(`article.id`, 'desc')
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    articles().count({ total: '*' }),
  ])
  const [rows, totals] = answers

  // Knex types count() rows loosely; it is one row with `total`.
  const count = toNumber(readAs(totalRowsSchema, totals, 'the ranking total')[0]?.total)
  return {
    data: readAs(rankedRowsSchema, rows, 'the ranked articles').map((row) => ({
      documentId: row.document_id,
      likes: toNumber(row.likes),
      boosts: toNumber(row.boosts),
      replies: toNumber(row.replies),
    })),
    meta: {
      pagination: { page, pageSize, pageCount: Math.ceil(count / pageSize), total: count },
    },
  }
}

export default (): {
  statsForArticles: typeof statsForArticles
  rankArticles: typeof rankArticles
} => ({
  statsForArticles,
  rankArticles,
})
