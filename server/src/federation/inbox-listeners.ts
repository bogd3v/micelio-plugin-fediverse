import type {
  Context,
  Federation,
  InboxContext,
  InboxListener,
  InboxListenerSetters,
} from '@fedify/fedify'
import {
  Accept,
  Announce,
  Article,
  Block,
  Create,
  Delete,
  Follow,
  getActorHandle,
  isActor,
  Like,
  Note,
  Undo,
  Update,
  type Activity,
  type Actor,
} from '@fedify/fedify/vocab'

import { INBOX_PATH, SHARED_INBOX_PATH } from '../constants/paths'
import { getActorUsernames } from '../services/actor-profile'
import { siteByIdentifier, type ActorSite } from '../services/actor-sites'
import { findPublishedArticle, resolveArticleId } from '../services/articles'
import {
  isActorBlocked,
  markReachable,
  recordFollower,
  removeFollower,
} from '../services/followers'
import { recordInteraction, removeInteraction } from '../services/interactions'
import { removeReply, updateReply } from '../services/replies'
import { ingestReplyThread } from '../services/reply-threads'
import type { FediverseContextData } from '../types/federation'
import type { InteractionType } from '../types/interactions'
import type { ReplyContext } from '../types/replies'
import { cleanRemoteText } from '../utils/remote-text'
import { describeRemoteActor, extractAvatarUrl } from './remote-actors'
import { threadFetcher } from './thread-fetcher'

/** Registers every inbox listener, each clearing the sender's unreachable flag first. */
export function registerInboxListeners(federation: Federation<FediverseContextData>): void {
  // Every inbox listener below clears the sender's unreachable flag first (`heardFrom`).
  const setInboxListeners = federation.setInboxListeners.bind(federation)
  federation.setInboxListeners = (...args: Parameters<typeof setInboxListeners>) =>
    heardFromListeners(setInboxListeners(...args))

  federation
    .setInboxListeners(INBOX_PATH, SHARED_INBOX_PATH)
    .on(Follow, async (ctx, follow) => {
      const strapi = ctx.data.strapi
      const actorId = follow.actorId
      if (actorId === null || actorId === undefined) return

      // Only accept follows addressed to the actor of a site (relevant for the
      // shared inbox, which receives activities for any recipient).
      const targetId = follow.objectId?.href
      const target = await actorOfUri(ctx, follow.objectId)
      if (target === null || target === undefined) {
        strapi.log.warn(`[fediverse] ignoring Follow addressed at ${targetId ?? '(none)'}`)
        return
      }

      // Dereference the remote actor for display data (name, inbox, icon).
      let remoteActor: Actor | null = null
      try {
        const found = await ctx.lookupObject(actorId)
        // What answers at an actor id but is no actor has no name, inbox or avatar to keep.
        remoteActor = isActor(found) ? found : null
      } catch (error) {
        strapi.log.warn(`[fediverse] failed to look up follower actor ${actorId.href}`, { error })
      }

      let handle: string | null = null
      try {
        handle = cleanRemoteText(await getActorHandle(remoteActor ?? actorId))
      } catch {
        handle = null
      }

      const name =
        cleanRemoteText(remoteActor?.name) ??
        cleanRemoteText(remoteActor?.preferredUsername) ??
        handle

      const avatar = await extractAvatarUrl(strapi, remoteActor, ctx.documentLoader)

      const follower = await recordFollower(
        strapi,
        {
          actorId: actorId.href,
          handle,
          name,
          inbox: remoteActor?.inboxId?.href ?? null,
          avatar,
        },
        target.site.documentId
      )

      // A blocked actor gets no answer at all: an Accept would show the follow as
      // accepted on its server, and a Reject would tell it that it is blocked.
      if (follower.blocked) return

      if (
        remoteActor === null ||
        remoteActor === undefined ||
        remoteActor.inboxId === null ||
        remoteActor.inboxId === undefined
      ) {
        // Without the remote actor's inbox we cannot deliver a signed Accept;
        // the follow is recorded, and the remote side keeps it as pending.
        strapi.log.error(
          `[fediverse] could not resolve an inbox for ${actorId.href}; recorded follow without Accept`
        )
        return
      }

      // Answer with a signed Accept so the remote server completes the follow.
      await ctx.sendActivity(
        { identifier: target.identifier },
        remoteActor,
        new Accept({
          actor: ctx.getActorUri(target.identifier),
          object: follow,
          to: actorId,
        })
      )

      strapi.log.info(`[fediverse] follow accepted: ${handle ?? actorId.href}`)
    })
    .on(Undo, async (ctx, undo) => {
      const strapi = ctx.data.strapi
      if (undo.actorId === null || undo.actorId === undefined) return

      // The Undo embeds the original activity. Only the *outer* actor is covered
      // by the verified HTTP signature, so the embedded one must match it —
      // otherwise any server could undo somebody else's follow or like.
      const undone = await undo.getObject({
        documentLoader: ctx.documentLoader,
        suppressError: true,
      })
      if (undone instanceof Follow || undone instanceof Like || undone instanceof Announce) {
        if (undone.actorId?.href !== undo.actorId.href) {
          strapi.log.warn(
            `[fediverse] ignoring Undo from ${undo.actorId.href}: embedded activity belongs to ${undone.actorId?.href ?? 'nobody'}`
          )
          return
        }
      }

      if (undone instanceof Follow) {
        const target = await actorOfUri(ctx, undone.objectId)
        // The embedded actor is the sender's: checked above.
        const removed = await removeFollower(strapi, undo.actorId.href, target?.site.documentId)
        if (removed) {
          strapi.log.info(`[fediverse] unfollowed: ${undo.actorId.href}`)
        }
        return
      }

      if (undone instanceof Like || undone instanceof Announce) {
        const type: InteractionType = undone instanceof Like ? 'like' : 'boost'
        if (undone.objectId === null || undone.objectId === undefined) return
        const articleDocumentId = await resolveArticleId(
          strapi,
          undone.objectId.href,
          replyContext(ctx).parseArticleUri
        )
        if (!articleDocumentId) return

        const removed = await removeInteraction(strapi, {
          type,
          actorId: undo.actorId.href,
          articleDocumentId,
        })
        if (removed) {
          strapi.log.info(
            `[fediverse] ${type} withdrawn by ${undo.actorId.href} on ${articleDocumentId}`
          )
        }
        return
      }

      strapi.log.warn(
        `[fediverse] ignoring Undo whose object is not an embedded Follow, Like or Announce (${undo.objectId?.href ?? 'no object id'})`
      )
    })
    .on(Like, (ctx, like) => receiveInteraction('like', ctx, like))
    .on(Announce, (ctx, announce) => receiveInteraction('boost', ctx, announce))
    .on(Block, async (ctx, block) => {
      const strapi = ctx.data.strapi
      if (block.actorId === null || block.actorId === undefined) return

      // A remote actor blocking us implies they no longer follow us.
      const target = await actorOfUri(ctx, block.objectId)
      const removed = await removeFollower(strapi, block.actorId.href, target?.site.documentId)
      if (removed) {
        strapi.log.info(`[fediverse] removed follower after Block from ${block.actorId.href}`)
      }
    })
    .on(Create, async (ctx, create) => {
      const strapi = ctx.data.strapi
      const note = await create.getObject({
        documentLoader: ctx.documentLoader,
        suppressError: true,
      })
      if (
        !(note instanceof Note) ||
        note.id === null ||
        note.id === undefined ||
        create.actorId === null ||
        create.actorId === undefined
      )
        return

      // The activity is signature-verified for `create.actor`; a Note claiming a
      // different author would let one server post as another.
      if (note.attributionId?.href !== create.actorId.href) {
        strapi.log.warn(`[fediverse] ignoring Note ${note.id.href}: author does not match sender`)
        return
      }
      if (note.replyTargetId === null || note.replyTargetId === undefined) return

      const actor = await create.getActor({
        documentLoader: ctx.documentLoader,
        suppressError: true,
      })
      const remote = await describeRemoteActor(strapi, actor, create.actorId, ctx.documentLoader)

      const result = await ingestReplyThread(
        strapi,
        {
          uri: note.id.href,
          inReplyTo: note.replyTargetId.href,
          contentHtml: String(note.content ?? ''),
          actorId: create.actorId.href,
          ...remote,
        },
        await loadReplyContext(ctx),
        threadFetcher(ctx)
      )
      if (result.status === 'applied') {
        strapi.log.info(
          `[fediverse] reply from ${remote.handle ?? create.actorId.href} stored as a PENDING comment`
        )
      } else {
        strapi.log.debug(`[fediverse] reply ${note.id.href} ignored: ${result.reason}`)
      }
    })
    .on(Update, async (ctx, update) => {
      const strapi = ctx.data.strapi
      const note = await update.getObject({
        documentLoader: ctx.documentLoader,
        suppressError: true,
      })
      if (
        !(note instanceof Note) ||
        note.id === null ||
        note.id === undefined ||
        update.actorId === null ||
        update.actorId === undefined
      )
        return

      const result = await updateReply(
        strapi,
        {
          uri: note.id.href,
          actorId: update.actorId.href,
          contentHtml: String(note.content ?? ''),
        },
        await loadReplyContext(ctx)
      )
      if (result.status === 'applied') {
        strapi.log.info(`[fediverse] reply ${note.id.href} edited; sent back to PENDING`)
      }
    })
    .on(Delete, async (ctx, del) => {
      const strapi = ctx.data.strapi
      if (
        del.objectId === null ||
        del.objectId === undefined ||
        del.actorId === null ||
        del.actorId === undefined
      )
        return

      const result = await removeReply(strapi, {
        uri: del.objectId.href,
        actorId: del.actorId.href,
      })
      if (result.status === 'applied') {
        strapi.log.info(`[fediverse] reply ${del.objectId.href} deleted remotely; marked removed`)
      }
    })
    .onError((ctx, error) => {
      ctx.data.strapi.log.error(`[fediverse] inbox listener failed: ${error.message}`)
    })
}

/**
 * The actor of a site that an activity names as its object, or `null` when the id is not one of
 * ours or no site has that identifier. The default site's when the activity names none.
 */
async function actorOfUri(
  ctx: Context<FediverseContextData>,
  id: URL | null
): Promise<{ identifier: string; site: ActorSite } | null> {
  if (id === null || id === undefined) return null
  const parsed = ctx.parseUri(id)
  if (parsed?.type !== 'actor') return null
  const site = await siteByIdentifier(ctx.data.strapi, parsed.identifier)
  return site?.identifier === null || site?.identifier === undefined
    ? null
    : { identifier: parsed.identifier, site }
}

/** What reply handling needs, with the blog's usernames as the default site has them now. */
async function loadReplyContext(ctx: Context<FediverseContextData>): Promise<ReplyContext> {
  return { ...replyContext(ctx), actorUsernames: await getActorUsernames(ctx.data.strapi) }
}

function replyContext(ctx: {
  parseUri(uri: URL): { type: string; class?: unknown; values?: Record<string, string> } | null
}): ReplyContext {
  return {
    actorUsernames: [],
    parseArticleUri(uri) {
      try {
        const parsed = ctx.parseUri(new URL(uri))
        return parsed?.type === 'object' && parsed.class === Article
          ? (parsed.values?.documentId ?? null)
          : null
      } catch {
        return null
      }
    },
  }
}

/**
 * Records a `Like`/`Announce` of one of our articles. Anything else — other
 * servers' posts, unpublished articles, blocked actors — is ignored.
 */
async function receiveInteraction(
  type: InteractionType,
  ctx: InboxContext<FediverseContextData>,
  activity: Like | Announce
): Promise<void> {
  const strapi = ctx.data.strapi
  if (
    activity.actorId === null ||
    activity.actorId === undefined ||
    activity.objectId === null ||
    activity.objectId === undefined
  )
    return

  const articleDocumentId = await resolveArticleId(
    strapi,
    activity.objectId.href,
    replyContext(ctx).parseArticleUri
  )
  if (!articleDocumentId) return
  if (((await findPublishedArticle(strapi, articleDocumentId)) ?? null) === null) return
  if (await isActorBlocked(strapi, activity.actorId.href)) return

  const actor = await activity.getActor({
    documentLoader: ctx.documentLoader,
    suppressError: true,
  })
  let handle: string | null = null
  try {
    handle = cleanRemoteText(await getActorHandle(actor ?? activity.actorId))
  } catch {
    handle = null
  }

  const result = await recordInteraction(strapi, {
    type,
    actorId: activity.actorId.href,
    handle,
    articleDocumentId,
  })
  if (result === 'created') {
    strapi.log.info(
      `[fediverse] ${type} from ${handle ?? activity.actorId.href} on ${articleDocumentId}`
    )
  }
}

/**
 * Wraps an inbox listener so that any activity from a follower flagged
 * unreachable first clears the flag: the follower's server answers again.
 */
function heardFrom<TActivity extends Activity>(
  listener: InboxListener<FediverseContextData, TActivity>
): InboxListener<FediverseContextData, TActivity> {
  return async (ctx, activity) => {
    const { strapi } = ctx.data
    if (activity.actorId !== null && activity.actorId !== undefined) {
      try {
        const cleared = await markReachable(strapi, activity.actorId.href)
        if (cleared > 0) strapi.log.info(`[fediverse] ${activity.actorId.href} is reachable again`)
      } catch (error) {
        strapi.log.warn(
          `[fediverse] could not clear the unreachable flag: ${error instanceof Error ? error.name : 'unknown error'}`
        )
      }
    }
    await listener(ctx, activity)
  }
}

/**
 * Makes every listener registered on `setters` clear the sender's unreachable flag first,
 * so no listener has to remember to. `on` keeps returning the same object, so the
 * chain of registrations reads as before.
 */
function heardFromListeners(
  setters: InboxListenerSetters<FediverseContextData>
): InboxListenerSetters<FediverseContextData> {
  const register = setters.on.bind(setters)
  setters.on = (type, listener) => register(type, heardFrom(listener))
  return setters
}
