import type { Federation } from '@fedify/fedify'
import { Article, Note, type Object as ApObject } from '@fedify/fedify/vocab'

import pkg from '../../../package.json'
import {
  ARTICLE_PATH,
  FOLLOWERS_PATH,
  NODEINFO_PATH,
  NOTE_PATH,
  OUTBOX_PATH,
} from '../constants/paths'
import { ARTICLE_UID } from '../constants/uids'
import { defaultIdentifier, siteByIdentifier } from '../services/actor-sites'
import {
  buildArticle,
  buildArticleActivity,
  findPublishedArticle,
  frontendDefaultLocale,
  listPublishedArticles,
} from '../services/articles'
import { countFollowers, listFollowers } from '../services/followers'
import { getObjectType } from '../services/object-type'
import { buildNote, findServedReply } from '../services/reply-notes'
import type { FediverseContextData } from '../types/federation'

const OUTBOX_PAGE_SIZE = 20
/** Largest outbox cursor (an offset) served; a larger one is clamped, never sent to the database. */
const OUTBOX_MAX_CURSOR = 100_000

/** Registers the followers, reply note, article, outbox and NodeInfo dispatchers. */
export function registerContentDispatchers(federation: Federation<FediverseContextData>): void {
  federation
    .setFollowersDispatcher(FOLLOWERS_PATH, async (ctx, identifier, cursor) => {
      const site = await siteByIdentifier(ctx.data.strapi, identifier)
      if (site === null || site === undefined) return null
      // Single page: all non-blocked followers, no pagination cursor.
      if (cursor !== null && cursor !== undefined) return { items: [] }

      const followers = await listFollowers(ctx.data.strapi, { site: site.documentId })
      return {
        items: followers.map((follower) => ({
          id: new URL(follower.actorId),
          inboxId: follower.inbox ? new URL(follower.inbox) : null,
        })),
      }
    })
    .setCounter(async (ctx, identifier) => {
      const site = await siteByIdentifier(ctx.data.strapi, identifier)
      if (site === null || site === undefined) return null
      return await countFollowers(ctx.data.strapi, { site: site.documentId })
    })

  // A moderator's reply: served only while it is shown (a removed one is a 404, as its Tombstone says).
  federation.setObjectDispatcher(Note, NOTE_PATH, async (ctx, values) => {
    const served = await findServedReply(ctx.data.strapi, values.documentId)
    return served === null || served === undefined
      ? null
      : buildNote(ctx, await defaultIdentifier(ctx.data.strapi), served.comment, served.target)
  })

  // Keyed by `Article` for the route and the id; the object is a `Note` when the site chose that.
  federation.setObjectDispatcher<ApObject, 'documentId'>(
    Article,
    ARTICLE_PATH,
    async (ctx, values) => {
      const record = await findPublishedArticle(ctx.data.strapi, values.documentId)
      if (record === null || record === undefined) return null
      return buildArticle(
        ctx,
        await defaultIdentifier(ctx.data.strapi),
        record,
        await getObjectType(ctx.data.strapi),
        await frontendDefaultLocale(ctx.data.strapi)
      )
    }
  )

  federation
    .setOutboxDispatcher(OUTBOX_PATH, async (ctx, identifier, cursor) => {
      const site = await siteByIdentifier(ctx.data.strapi, identifier)
      if (site === null || site === undefined) return null
      // The articles belong to the default site's actor; another site's outbox is empty.
      if (!site.isDefault) return { items: [], nextCursor: null }

      const start = Math.min(
        Math.max(0, Number.parseInt(cursor ?? '0', 10) || 0),
        OUTBOX_MAX_CURSOR
      )
      const { items, total } = await listPublishedArticles(ctx.data.strapi, {
        start,
        limit: OUTBOX_PAGE_SIZE,
      })
      const next = start + OUTBOX_PAGE_SIZE
      const objectType = await getObjectType(ctx.data.strapi)
      const defaultLocale = await frontendDefaultLocale(ctx.data.strapi)
      return {
        items: items.map((record) =>
          buildArticleActivity('create', ctx, identifier, record, objectType, defaultLocale)
        ),
        nextCursor: next < total ? String(next) : null,
      }
    })
    .setCounter(async (ctx, identifier) => {
      const site = await siteByIdentifier(ctx.data.strapi, identifier)
      if (site === null || site === undefined) return null
      if (!site.isDefault) return 0
      const { total } = await listPublishedArticles(ctx.data.strapi, { start: 0, limit: 1 })
      return total
    })
    .setFirstCursor(async () => '0')

  federation.setNodeInfoDispatcher(NODEINFO_PATH, async (ctx) => {
    const strapi = ctx.data.strapi

    let localPosts = 0
    try {
      localPosts = await strapi.documents(ARTICLE_UID).count({ status: 'published' })
    } catch (error) {
      strapi.log.warn('[fediverse] failed to count published articles for NodeInfo', { error })
    }

    return {
      software: {
        name: 'micelio-cms',
        version: pkg.version,
      },
      protocols: ['activitypub'],
      openRegistrations: false,
      usage: {
        users: { total: 1 },
        localPosts,
        localComments: 0,
      },
    }
  })
}
