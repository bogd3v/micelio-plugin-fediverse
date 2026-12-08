import type { Context as KoaContext } from 'koa'

import { FEDERATION_PREFIXES, INBOX_PATH, SHARED_INBOX_PATH } from '../constants/paths'
import type { RequestGuardKind } from '../types/request-guard'

const INBOX_PATTERNS = [INBOX_PATH, SHARED_INBOX_PATH].map(pathTemplateToRegExp)

/**
 * The path Fedify routes on: `@fedify/koa` builds its `Request` from `ctx.url`,
 * and the WHATWG parser resolves `.`, `..` and `%2e` segments. Classifying the
 * raw `ctx.path` would let `/fediverse/user/x/./inbox` reach the inbox as a read.
 */
export function routedPath(ctx: KoaContext): string {
  try {
    return new URL(ctx.url, 'http://localhost').pathname
  } catch {
    return ctx.path
  }
}

/** Whether `path` is one of the paths Fedify answers. */
export function isFederationPath(path: string): boolean {
  return FEDERATION_PREFIXES.some((prefix) => path.startsWith(prefix))
}

/** `inbox` for a `POST` to the shared or an actor inbox, `read` for anything else. */
export function requestGuardKind(method: string, path: string): RequestGuardKind {
  return method === 'POST' && INBOX_PATTERNS.some((pattern) => pattern.test(path))
    ? 'inbox'
    : 'read'
}

/** Turns a Fedify URI template into an exact-match regex (one segment per variable). */
function pathTemplateToRegExp(template: string): RegExp {
  const pattern = template
    .split(/\{[^}]+\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]+')
  // A trailing slash still counts as the inbox, so it cannot dodge the guard.
  return new RegExp(`^${pattern}/?$`)
}
