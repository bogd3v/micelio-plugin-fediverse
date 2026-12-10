import type { Core } from '@strapi/strapi'
import type { Context as KoaContext } from 'koa'

import { ACTOR_PATH, WEBFINGER_PATH } from '../constants/paths'
import { getActorUsernames } from '../services/actor-profile'
import { isSiteHost, siteByHandleHost } from '../services/actor-sites'
import { frontendBaseUrl } from '../utils/frontend-url'
import { publicOrigin } from '../utils/public-origin'
import { routedPath } from './requests'

/**
 * Answers the WebFinger request for a handle on one of the hosts of a site, or returns `false`
 * and leaves the request to Fedify.
 *
 * @remarks
 * Fedify resolves an `acct:` resource only on the request's own host and on the one handle host it
 * was created with, and the hosts of a site change at runtime. So when the host of the resource is
 * one of the hosts of a site, the plugin writes the (small) JRD itself: the subject as asked, the
 * actor as `self` and the frontend as the profile page. The ids still come from `URL`.
 */
export async function answerSiteWebFinger(strapi: Core.Strapi, ctx: KoaContext): Promise<boolean> {
  if (ctx.method !== 'GET' || routedPath(ctx) !== WEBFINGER_PATH) return false
  const resource = ctx.query.resource
  const match = typeof resource === 'string' ? /^acct:([^@]+)@([^@]+)$/i.exec(resource) : null
  const [, username = '', domain] = match ?? []
  // Each group takes at least one character, so one is missing only when nothing matched.
  if (!domain || !(await isSiteHost(strapi, domain))) return false

  const host = domain.toLowerCase()
  const site = await siteByHandleHost(strapi, host)
  const usernames = site ? await getActorUsernames(strapi, site.documentId) : []
  if (
    site?.identifier === null ||
    site?.identifier === undefined ||
    !usernames.includes(username.toLowerCase())
  ) {
    ctx.status = 404
    ctx.type = 'text/plain'
    ctx.body = 'Not found'
    return true
  }
  const origin = publicOrigin() ?? `${ctx.protocol}://${ctx.host}`
  const actor = new URL(
    ACTOR_PATH.replace('{identifier}', encodeURIComponent(site.identifier)),
    origin
  )
  ctx.status = 200
  ctx.set('Access-Control-Allow-Origin', '*')
  ctx.type = 'application/jrd+json'
  ctx.body = {
    subject: `acct:${username}@${host}`,
    aliases: [actor.href],
    links: [
      { rel: 'self', href: actor.href, type: 'application/activity+json' },
      {
        rel: 'http://webfinger.net/rel/profile-page',
        href: new URL(frontendBaseUrl()).href,
      },
    ],
  }
  return true
}
