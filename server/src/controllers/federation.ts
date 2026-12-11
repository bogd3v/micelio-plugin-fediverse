import type { Core } from '@strapi/strapi'
import type { Ability } from '@casl/ability'

import { ARTICLE_UID } from '../constants/uids'
import { getDefaultLocale } from '../services/articles'
import { describeFederation, federateBlocker } from '../services/federation-panel'
import { federateArticle } from '../services/publisher'
import { siteOfRequest } from '../services/sites'
import type { FederateResult } from '../types/federation-panel'
import { sendProblem } from '../utils/problem'

/** Content Manager's `permission-checker` service, as far as the panel calls it. */
interface PermissionCheckers {
  create(options: { userAbility: Ability; model: string }): {
    /** Whether the ability forbids the action: on the model, or on the given document. */
    cannot: Record<'read' | 'publish', (document?: object) => boolean>
  }
}

interface Context {
  /** Every route that reads it declares `:documentId`. */
  params: { documentId: string }
  query: Record<string, unknown>
  state: { userAbility?: Ability }
  status: number
  type: string
  body: unknown
}

/**
 * The federation panel of the Content Manager: admin routes, so they need an admin session, and
 * Content Manager permissions on articles, checked the way Content Manager checks its own.
 */
export default ({
  strapi,
}: {
  strapi: Core.Strapi
}): Record<'find' | 'federate', (ctx: Context) => Promise<void>> => {
  /**
   * Reads the article the request names, in the locale the editor has open, and checks that the
   * admin may do `action` on it. Answers the problem itself and returns `null` when not.
   */
  async function authorize(ctx: Context, action: 'read' | 'publish') {
    const { documentId } = ctx.params
    const queried = ctx.query.locale
    const locale =
      typeof queried === 'string' && queried !== '' ? queried : await getDefaultLocale(strapi)

    if (ctx.state.userAbility === null || ctx.state.userAbility === undefined) {
      sendProblem(ctx, 403, 'forbidden', `Your role may not ${action} articles.`)
      return null
    }
    const checker = strapi
      .plugin('content-manager')
      .service<PermissionCheckers>('permission-checker')
      .create({ userAbility: ctx.state.userAbility, model: ARTICLE_UID })
    // As Content Manager does: the role first, so a role with no access learns nothing about
    // which ids exist; then the document, whose conditions (e.g. "is creator") need its relations.
    if (checker.cannot[action]()) {
      sendProblem(ctx, 403, 'forbidden', `Your role may not ${action} articles.`)
      return null
    }
    const document = await strapi
      .documents(ARTICLE_UID)
      .findOne({ documentId, locale, populate: { createdBy: true } })
    if (document === null || document === undefined) {
      sendProblem(ctx, 404, 'article-not-found', 'There is no such article in this locale.')
      return null
    }
    if (checker.cannot[action](document)) {
      sendProblem(ctx, 403, 'forbidden', `Your role may not ${action} this article.`)
      return null
    }
    const site = await siteOfRequest(strapi, ctx)
    if (site === null || site === undefined) {
      sendProblem(ctx, 404, 'unknown-site', 'There is no such site.')
      return null
    }
    return { documentId, locale, site }
  }

  return {
    async find(ctx) {
      const target = await authorize(ctx, 'read')
      if (target === null || target === undefined) return
      ctx.body = await describeFederation(strapi, target.documentId, target.locale, target.site)
    },

    async federate(ctx) {
      const target = await authorize(ctx, 'publish')
      if (target === null || target === undefined) return

      const blocker = await federateBlocker(strapi, target.documentId, target.locale)
      if (blocker !== null && blocker !== undefined) {
        sendProblem(
          ctx,
          409,
          blocker,
          blocker === 'locale-not-federated'
            ? 'Federate now works from the default language: translations go with it.'
            : 'Only a published version with a title and slug can be federated.'
        )
        return
      }

      let outcome
      try {
        outcome = await federateArticle(strapi, target.documentId, target.site)
      } catch (error) {
        // The activity could not be queued (e.g. the queue's database is down).
        strapi.log.error(
          `[fediverse] "Federate now" for ${target.documentId} failed: ${error instanceof Error ? error.name : 'unknown error'}`
        )
        sendProblem(
          ctx,
          503,
          'queue-unavailable',
          'The activity could not be queued; try again in a moment.'
        )
        return
      }
      if (outcome.status === 'not-federable') {
        // Unpublished between the check above and the send.
        sendProblem(
          ctx,
          409,
          'article-not-published',
          'Only a published version with a title and slug can be federated.'
        )
        return
      }
      const result: FederateResult = {
        activity: outcome.type,
        queued: outcome.fanOut.queued,
        skipped: outcome.fanOut.skipped,
      }
      ctx.status = 202
      ctx.body = result
    },
  }
}
