import type { InboxContext } from '@fedify/fedify'
import {
  isActor,
  Note,
  Object as ApObject,
  PUBLIC_COLLECTION,
  type DocumentLoader,
} from '@fedify/fedify/vocab'

import { defaultIdentifier } from '../services/actor-sites'
import type { FediverseContextData } from '../types/federation'
import type { FetchedNote, RemoteAuthor, ThreadFetcher } from '../types/replies'
import { untilAborted } from '../utils/abortable'
import { describeRemoteActor } from './remote-actors'

/**
 * How reply ingestion fetches the notes above a reply and their authors: with
 * the blog's signed document loader (servers that require authorized fetch
 * answer it), bounded by the caller's signal.
 */
export function threadFetcher(ctx: InboxContext<FediverseContextData>): ThreadFetcher {
  const strapi = ctx.data.strapi
  let signed: Promise<DocumentLoader> | undefined
  const loaderFor = async (signal: AbortSignal): Promise<DocumentLoader> => {
    signed ??= (async () =>
      ctx.getDocumentLoader({ identifier: await defaultIdentifier(strapi) }))()
    const loader = await signed
    return (url, options) => loader(url, { ...options, signal })
  }

  return {
    async fetchNote(uri, signal): Promise<FetchedNote | null> {
      let url: URL
      try {
        url = new URL(uri)
      } catch {
        return null
      }
      // Our own ids that matched nothing stored are not fetched back from ourselves.
      if (!['http:', 'https:'].includes(url.protocol) || (ctx.parseUri(url) ?? null) !== null)
        return null

      let note: unknown
      try {
        // Loaded directly, not through `lookupObject`: that falls back to an unsigned
        // WebFinger lookup when the fetch fails, which could hand back another host's note.
        const documentLoader = await loaderFor(signal)
        const { document, documentUrl } = await documentLoader(url.href)
        if (new URL(documentUrl).origin !== url.origin) return null
        note = await ApObject.fromJsonLd(document, {
          documentLoader,
          contextLoader: ctx.contextLoader,
        })
      } catch (error) {
        strapi.log.debug(
          `[fediverse] could not fetch ${url.href}: ${error instanceof Error ? error.message : 'unknown error'}`
        )
        return null
      }
      if (
        !(note instanceof Note) ||
        note.id === null ||
        note.id === undefined ||
        note.attributionId === null ||
        note.attributionId === undefined
      )
        return null
      // The note's server vouches only for its own ids and actors, as the signature
      // does for a delivered note; a redirect to another host is refused above.
      if (note.id.origin !== url.origin || note.attributionId.origin !== url.origin) return null
      if (!isPublicNote(note)) return null

      return {
        uri: note.id.href,
        inReplyTo: note.replyTargetId?.href ?? null,
        contentHtml: String(note.content ?? ''),
        actorId: note.attributionId.href,
      }
    },

    async describeAuthor(actorId, signal): Promise<RemoteAuthor> {
      try {
        const documentLoader = await loaderFor(signal)
        const actor = await ctx.lookupObject(actorId, { documentLoader, signal })
        return await untilAborted(
          describeRemoteActor(
            strapi,
            isActor(actor) ? actor : null,
            new URL(actorId),
            documentLoader
          ),
          signal
        )
      } catch {
        // Out of time or unreachable: the comment is stored with the actor id as its author name.
        return { handle: null, name: null, avatar: null }
      }
    },
  }
}

/** Whether a note is addressed to the public: only those may become comments on a public site. */
function isPublicNote(note: Note): boolean {
  return [...note.toIds, ...note.ccIds].some((id) => id.href === PUBLIC_COLLECTION.href)
}
