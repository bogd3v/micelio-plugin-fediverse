import { setTimeout as pause } from 'node:timers/promises'

import type { Core } from '@strapi/strapi'

import {
  createExponentialBackoffPolicy,
  createFederation,
  type Context,
  type Federation,
  type RetryPolicy,
} from '@fedify/fedify'
import { Image, type Person, PropertyValue } from '@fedify/fedify/vocab'
import { createMiddleware } from '@fedify/koa'
import type { Context as KoaContext } from 'koa'

import { AttributedPerson } from './attributed-actor'
import { QUEUE_STOP_TIMEOUT_MS } from './constants/queue'
import type { RequestGuard } from './types/request-guard'
import { logInboxSignatureRefused } from './utils/security-log'
import { getActorProfile } from './services/actor-profile'
import { type ActorSite, siteByIdentifier } from './services/actor-sites'
import { configuredEncryptionKey } from './services/keys'
import { settleDelivery } from './services/delivery-outcomes'
import { recordInboxRefusal } from './services/inbox-refusals'
import type { ActorProfileField } from './types/actor-profile'
import type { FederationBackend, FediverseContextData, FederationSetup } from './types/federation'
import { escapeHtml } from './utils/html'
import { createFederationBackend } from './utils/federation-backend'
import { currentObservation, ObservedMessageQueue } from './utils/observed-queue'
import { publicOrigin } from './utils/public-origin'
import { FEDERATION_SECURITY_HEADERS } from './utils/security-headers'
import { inboxDigestRefusal } from './inbox-digest'
import { describeDeliveryError } from './utils/delivery-error'
import { registerActorDispatchers } from './federation/actor-dispatchers'
import { WARNING_INTERVAL_MS } from './federation/constants'
import { registerContentDispatchers } from './federation/content-dispatchers'
import {
  ActorKeyUnavailableError,
  isActorKeyFailure,
  logDeliveryFailure,
  mayLog,
} from './federation/failure-logs'
import { registerInboxListeners } from './federation/inbox-listeners'
import { isFederationPath, requestGuardKind, routedPath } from './federation/requests'
import { answerSiteWebFinger } from './federation/webfinger'

/** When a dropped, undecryptable queued delivery was last logged. */
const lastUnreadableLog = new Map<string, number>()

/** A host or a test sets these in the configuration; a function is all that can be checked. */
function isRetryPolicy(value: unknown): value is RetryPolicy {
  return typeof value === 'function'
}

function isRequestGuard(value: unknown): value is RequestGuard {
  return typeof value === 'function'
}

/** Mastodon renders a PropertyValue's value as HTML, so the URL becomes a link. */
function profileField(field: ActorProfileField): PropertyValue {
  const href = escapeHtml(field.url)
  const label = escapeHtml(field.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))
  return new PropertyValue({
    name: field.name,
    value: `<a href="${href}" rel="me nofollow noopener" target="_blank">${label}</a>`,
  })
}

/**
 * The blog actor, as served by the actor dispatcher and embedded in the
 * `Update(Person)` sent when the profile changes. Profile data comes from the
 * `global` single type (see services/actor-profile.ts); `attributionDomains`
 * goes through `AttributedPerson`, since Fedify's `Person` has no such property.
 */
export async function buildActor(
  ctx: Context<FediverseContextData>,
  identifier: string,
  found?: ActorSite
): Promise<Person> {
  const site = found ?? (await siteByIdentifier(ctx.data.strapi, identifier))
  if (site === null || site === undefined)
    throw new Error(`[fediverse] no site has the actor identifier "${identifier}"`)
  const actorUri = ctx.getActorUri(identifier)
  const profile = await getActorProfile(ctx.data.strapi, actorUri.href, site.documentId)
  const keyPairs = await ctx.getActorKeyPairs(identifier)
  // Fedify turns a failing key pairs dispatcher into no keys; an actor served
  // without its key would look like a new identity to remote servers.
  // Fedify signs HTTP requests with the first RSASSA-PKCS1-v1_5 pair, so
  // `publicKey` must be that one whatever the order of the stored pairs.
  const httpSignatureKey = keyPairs.find(
    (keyPair) => keyPair.privateKey.algorithm.name === 'RSASSA-PKCS1-v1_5'
  )
  if (httpSignatureKey === null || httpSignatureKey === undefined)
    throw new ActorKeyUnavailableError()

  return new AttributedPerson({
    id: actorUri,
    preferredUsername: profile.username,
    name: profile.name,
    summary: profile.summary,
    url: new URL(profile.url),
    inbox: ctx.getInboxUri(identifier),
    followers: ctx.getFollowersUri(identifier),
    outbox: ctx.getOutboxUri(identifier),
    discoverable: profile.discoverable,
    manuallyApprovesFollowers: false,
    icon: profile.iconUrl ? new Image({ url: new URL(profile.iconUrl) }) : null,
    image: profile.headerUrl ? new Image({ url: new URL(profile.headerUrl) }) : null,
    attachments: profile.fields.map(profileField),
    publicKey: httpSignatureKey.cryptographicKey,
    assertionMethods: keyPairs.map((keyPair) => keyPair.multikey),
    attributionDomains: profile.attributionDomains,
  })
}

/**
 * Builds the Fedify `Federation` of the blog actor, with every dispatcher and
 * inbox listener registered.
 *
 * @remarks
 * Outgoing activities go through `setup.backend`'s queue, so publishing returns
 * once they are enqueued and a failed delivery is retried with Fedify's default
 * backoff (`setup.retryPolicy` can replace it, for tests). The queue is not
 * started here: `startFederationQueue` does it at bootstrap, so messages left
 * by a previous run are picked up even before the first request. `getFederation`
 * keeps one per Strapi instance.
 */
function createFediverseFederation(setup: FederationSetup): Federation<FediverseContextData> {
  const { log, origin, backend } = setup
  const queue = new ObservedMessageQueue(backend.queue, {
    encryptionKey: setup.encryptionKey,
    settle: setup.settle,
    onUnreadable: setup.onUnreadable,
  })
  const defaultRetryPolicy = createExponentialBackoffPolicy()
  const federation = createFederation<FediverseContextData>({
    kv: backend.kv,
    // Outgoing only: incoming activities are still handled while the request is open.
    queue: { outbox: queue, fanout: queue },
    manuallyStartQueue: true,
    ...(origin ? { origin } : {}),
    outboxRetryPolicy: (context) => {
      // Fedify types the delay with a global `Temporal` the compiler does not have, so as `any`.
      const delay: unknown = (setup.retryPolicy?.() ?? defaultRetryPolicy)(context)
      const observation = currentObservation()
      if (observation) observation.retry = delay
      return delay
    },
    // Called for every failed attempt, retries included. Fedify's own LogTape line for
    // it does not name the activity; this one does, so a rejected delivery (e.g.
    // Mastodon answering 401/422) can be traced to the article.
    onOutboxError: (error, activity) => {
      const observation = currentObservation()
      if (observation) observation.failure = { error, activity }
      if (log) logDeliveryFailure(log, error, activity?.id?.href)
    },
    // Lets tests dereference a fake remote actor served from 127.0.0.1 (real
    // remotes are always public hosts). Never true outside NODE_ENV=test.
    allowPrivateAddress: process.env.NODE_ENV === 'test',
  })

  // Only a 404 or 410 from the inbox, or a held activity that expired: Fedify does not retry it.
  federation.setOutboxPermanentFailureHandler((_ctx, values) => {
    const observation = currentObservation()
    if (observation) observation.permanent = { reason: values.reason, error: values.error }
  })

  registerActorDispatchers(federation, buildActor)
  registerContentDispatchers(federation)
  registerInboxListeners(federation)

  return federation
}

/** A Federation with the backend it runs on and, once started, its queue worker. */
interface FederationHandle {
  federation: Federation<FediverseContextData>
  backend: FederationBackend
  worker?: { stop: AbortController; running: Promise<void> }
}

const federations = new WeakMap<Core.Strapi, FederationHandle>()

/** Instances whose federation was stopped: a late call must not open a pool nothing closes. */
const stopped = new WeakSet<Core.Strapi>()

function handleOf(strapi: Core.Strapi): FederationHandle {
  if (stopped.has(strapi)) throw new Error('[fediverse] federation is stopped')
  let handle = federations.get(strapi)
  if (handle === null || handle === undefined) {
    const backend = createFederationBackend(strapi)
    handle = {
      backend,
      federation: createFediverseFederation({
        log: strapi.log,
        origin: publicOrigin(),
        backend,
        encryptionKey: () => configuredEncryptionKey(strapi),
        settle: (observation) => settleDelivery(strapi, observation),
        onUnreadable: (error) => {
          if (mayLog(lastUnreadableLog, 'unreadable', 1)) {
            strapi.log.error(
              `[fediverse] a queued delivery was dropped: it cannot be decrypted (${error instanceof Error ? error.name : 'unknown error'}); ENCRYPTION_KEY changed since it was queued. Repeats are held back for a minute.`
            )
          }
        },
        retryPolicy: () => {
          const policy: unknown = strapi.config.get('plugin::fediverse.outboxRetryPolicy')
          return isRetryPolicy(policy) ? policy : undefined
        },
      }),
    }
    federations.set(strapi, handle)
  }
  return handle
}

/** One Federation per Strapi instance, shared by the middleware and the article publisher. */
export function getFederation(strapi: Core.Strapi): Federation<FediverseContextData> {
  return handleOf(strapi).federation
}

/** Fedify's key-value store, also used for small counters of the plugin. */
export function getFederationKv(strapi: Core.Strapi): FederationBackend['kv'] {
  return handleOf(strapi).backend.kv
}

/** Where Fedify keeps its state and queue: `postgres`, or `memory` (lost on restart). */
export function getFederationBackendKind(strapi: Core.Strapi): FederationBackend['kind'] {
  return handleOf(strapi).backend.kind
}

/**
 * Starts the worker that delivers queued activities; called by the plugin's
 * `bootstrap()`. Messages left by a previous run, retries included, are
 * delivered from here on. Does nothing if it already runs.
 */
export function startFederationQueue(strapi: Core.Strapi): void {
  const handle = handleOf(strapi)
  if (handle.worker !== null && handle.worker !== undefined) return
  const stop = new AbortController()
  const running = (async () => {
    try {
      await handle.federation.startQueue({ strapi }, { signal: stop.signal })
    } catch (error) {
      strapi.log.error(
        `[fediverse] the delivery queue stopped, so nothing is delivered until the next restart: ${describeDeliveryError(error) ?? 'unknown error'}`
      )
    }
  })()
  handle.worker = { stop, running }
}

/**
 * Stops the queue worker and closes the connections Fedify opened; called by the
 * plugin's `destroy()`. A delivery in flight gets `QUEUE_STOP_TIMEOUT_MS` to finish.
 */
export async function stopFederation(strapi: Core.Strapi): Promise<void> {
  const handle = federations.get(strapi)
  if (handle === null || handle === undefined) return
  federations.delete(strapi)
  stopped.add(strapi)
  if (handle.worker !== null && handle.worker !== undefined) {
    handle.worker.stop.abort()
    await Promise.race([
      handle.worker.running,
      pause(QUEUE_STOP_TIMEOUT_MS, undefined, { ref: false }),
    ])
  }
  await handle.backend.close()
}

/**
 * Koa middleware that hands federation paths to Fedify and passes every other
 * request on untouched.
 *
 * @remarks
 * Mounted in `register()`, ahead of `strapi::body`, so Fedify reads the raw
 * body that HTTP signature verification needs. A guard registered as
 * `plugin::fediverse.requestGuard` runs first and may answer the request
 * itself.
 */
export function mountFediverseMiddleware(
  strapi: Core.Strapi
): (ctx: KoaContext, next: () => Promise<void>) => Promise<void> {
  const fedify = createMiddleware<FediverseContextData, KoaContext>(getFederation(strapi), () => ({
    strapi,
  }))
  let lastGuardWarning = -Infinity
  const lastRefusalWarning = new Map<string, number>()

  /**
   * Runs the host app's guard (registered as `plugin::fediverse.requestGuard`,
   * e.g. a rate limiter). Read on every request: the root `register()` runs
   * after this plugin's, so the guard does not exist yet at mount time. A
   * missing guard, or one that fails, never blocks federation (fail open).
   */
  async function guardHandled(ctx: KoaContext): Promise<boolean> {
    const guard: unknown = strapi.config.get('plugin::fediverse.requestGuard')
    if (!isRequestGuard(guard)) return false
    try {
      return (await guard(ctx, requestGuardKind(ctx.method, routedPath(ctx)))) === true
    } catch {
      const now = Date.now()
      if (now - lastGuardWarning >= WARNING_INTERVAL_MS) {
        lastGuardWarning = now
        strapi.log.warn('[fediverse] request guard failed; letting federation requests through')
      }
      return false
    }
  }

  // `@fedify/koa` turns the Node request stream of every non-GET request into a
  // web stream *before* it knows whether the route is its own. That stream
  // pauses the shared Node stream once its queue fills (bodies of roughly 16 KB
  // and up), and since this middleware runs ahead of `strapi::body` nobody
  // drains it: any large POST/PUT elsewhere in the app (e.g. publishing a long
  // article in the admin) then hangs until the client gives up. Requests that
  // are not federation paths must therefore never reach it.
  //
  // The guard and the digest check run before Fedify touches the request
  // stream, so a request they reject is answered with its body unread.
  return async (ctx: KoaContext, next: () => Promise<void>): Promise<void> => {
    if (!isFederationPath(routedPath(ctx))) return next()
    // Before the guard and Fedify, so a refusal or an error carries them too.
    for (const [name, value] of Object.entries(FEDERATION_SECURITY_HEADERS)) ctx.set(name, value)
    if (await guardHandled(ctx)) return
    const isInbox = requestGuardKind(ctx.method, routedPath(ctx)) === 'inbox'
    const refusal = isInbox ? inboxDigestRefusal(ctx.req.headers) : null
    if (refusal) {
      ctx.status = 401
      ctx.type = 'text/plain'
      ctx.body = refusal.message
      logInboxSignatureRefused(strapi.log, routedPath(ctx), refusal.reason)
      void recordInboxRefusal(() => getFederationKv(strapi), strapi.log)
      const now = Date.now()
      if (now - (lastRefusalWarning.get(refusal.reason) ?? -Infinity) >= WARNING_INTERVAL_MS) {
        lastRefusalWarning.set(refusal.reason, now)
        strapi.log.warn(refusal.warning)
      }
      return
    }
    try {
      if (await answerSiteWebFinger(strapi, ctx)) return
      await fedify(ctx, next)
    } catch (error) {
      // Koa would print every such 500 with its stack, and the cause is already
      // in the log; the body stays generic for unauthenticated callers.
      if (!isActorKeyFailure(error)) throw error
      ctx.status = 500
      ctx.type = 'text/plain'
      ctx.body = 'Internal Server Error'
      return
    }
    // An inbox answers 401 only when the authentication is refused (HTTP
    // signature, digest, signer and actor mismatch, integrity proofs); the
    // response is left as it is.
    if (ctx.status === 401 && isInbox) {
      logInboxSignatureRefused(strapi.log, routedPath(ctx), 'invalid-signature')
      void recordInboxRefusal(() => getFederationKv(strapi), strapi.log)
    }
  }
}
