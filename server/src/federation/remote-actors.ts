import type { Core } from '@strapi/strapi'
import { getActorHandle, Link, type Actor, type DocumentLoader } from '@fedify/fedify/vocab'

import type { RemoteAuthor } from '../types/replies'
import { cleanRemoteText } from '../utils/remote-text'
import { safeRemoteUrl } from '../utils/remote-url'

/**
 * Longest avatar URL stored. Both columns that hold it (`follower.avatar`, `comment.authorAvatar`) are
 * Strapi `string`s, 255 characters: a longer value would make the comment write fail and lose the reply.
 */
const AVATAR_MAX_LENGTH = 255

/**
 * Extracts the avatar image URL from a remote actor's icon (Mastodon sends
 * an embedded Image with a url). Anything but an absolute http(s) URL of at
 * most `AVATAR_MAX_LENGTH` characters gives `null`, see `safeRemoteUrl`.
 */
export async function extractAvatarUrl(
  strapi: Core.Strapi,
  actor: Actor | null,
  documentLoader: DocumentLoader
): Promise<string | null> {
  if (actor === null || actor === undefined) return null
  try {
    const icon = await actor.getIcon({ documentLoader, suppressError: true })
    if (icon === null || icon === undefined) return null
    const url = icon.url instanceof Link ? icon.url.href : icon.url
    return safeRemoteUrl(url, AVATAR_MAX_LENGTH)
  } catch (error) {
    strapi.log.warn('[fediverse] failed to extract follower avatar', { error })
    return null
  }
}

/** The handle, display name and avatar of a remote actor; what cannot be read is `null`. */
export async function describeRemoteActor(
  strapi: Core.Strapi,
  actor: Actor | null,
  fallbackId: URL,
  documentLoader: DocumentLoader
): Promise<RemoteAuthor> {
  let handle: string | null = null
  try {
    handle = cleanRemoteText(await getActorHandle(actor ?? fallbackId))
  } catch {
    handle = null
  }
  const name = cleanRemoteText(actor?.name) || cleanRemoteText(actor?.preferredUsername) || handle
  return { handle, name, avatar: await extractAvatarUrl(strapi, actor, documentLoader) }
}
