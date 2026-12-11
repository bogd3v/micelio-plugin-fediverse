import type { Context, Federation } from '@fedify/fedify'
import type { Person } from '@fedify/fedify/vocab'

import { ACTOR_PATH } from '../constants/paths'
import { getActorUsernames } from '../services/actor-profile'
import { siteByHandleHost, siteByIdentifier, type ActorSite } from '../services/actor-sites'
import { getActorKeyPairs } from '../services/keys'
import type { FediverseContextData } from '../types/federation'
import { logKeyPairsFailure } from './failure-logs'

/** Registers the actor dispatcher, its WebFinger handle mapping and its key pairs dispatcher. */
export function registerActorDispatchers(
  federation: Federation<FediverseContextData>,
  buildActor: (
    ctx: Context<FediverseContextData>,
    identifier: string,
    found?: ActorSite
  ) => Promise<Person>
): void {
  federation
    .setActorDispatcher(ACTOR_PATH, async (ctx, identifier) => {
      const site = await siteByIdentifier(ctx.data.strapi, identifier)
      return site === null || site === undefined ? null : buildActor(ctx, identifier, site)
    })
    // The host of the `acct:` resource names the site (see `withHandleHost`), the username its actor.
    .mapHandle(async (ctx, username) => {
      // Fedify answers WebFinger with a request context, whose `url` is the one `withHandleHost` set.
      if (!('url' in ctx) || !(ctx.url instanceof URL)) return null
      const { url } = ctx
      const host = /^acct:[^@]+@([^@]+)$/i.exec(url.searchParams.get('resource') ?? '')?.[1]
      const site = await siteByHandleHost(ctx.data.strapi, (host ?? url.host).toLowerCase())
      if (site?.identifier === null || site?.identifier === undefined) return null
      const usernames = await getActorUsernames(ctx.data.strapi, site.documentId)
      return usernames.includes(username.toLowerCase()) ? site.identifier : null
    })
    .setKeyPairsDispatcher(async (context, identifier) => {
      const site = await siteByIdentifier(context.data.strapi, identifier)
      if (site === null || site === undefined) return []
      // Keys are persisted as JWKs in the plugin store; Fedify derives the
      // key ids (`#main-key`) from the current request origin. Fedify logs a
      // dispatcher error only as "no dispatcher registered", so log the cause.
      try {
        return await getActorKeyPairs(context.data.strapi, site.documentId)
      } catch (error) {
        logKeyPairsFailure(context.data.strapi, error)
        throw error
      }
    })
}
