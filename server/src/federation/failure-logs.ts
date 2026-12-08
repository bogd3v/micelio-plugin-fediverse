import type { Core } from '@strapi/strapi'
import { SendActivityError } from '@fedify/fedify'

import { ActorKeyDecryptionError } from '../utils/key-encryption'
import { WARNING_INTERVAL_MS } from './constants'

type Logger = Pick<Core.Strapi['log'], 'error'>

/**
 * Distinct key pairs failure lines kept for throttling. The lines come from a
 * fixed set (decryption messages and error names), so this only guards memory.
 */
const KEY_PAIRS_FAILURE_LINES_MAX = 32
/**
 * When each key pairs failure line was last logged by this process. Every actor,
 * WebFinger and signed request fails the same way until the key is fixed, so a
 * line is repeated at most once per `WARNING_INTERVAL_MS`, not once per request;
 * a failure that clears (a database outage) and comes back is logged again.
 */
const lastKeyPairsFailureLog = new Map<string, number>()

/** Distinct delivery failure lines kept for throttling; the map is emptied when it is full. */
const DELIVERY_FAILURE_LINES_MAX = 64
/** When each delivery failure line was last logged by this process. */
const lastDeliveryFailureLog = new Map<string, number>()

/**
 * Whether `line` may be logged now: not within `WARNING_INTERVAL_MS` of its last
 * time in `lastLogged`. Records the time when it may, and empties the map if it
 * reached `maxLines`, so a stream of distinct lines cannot grow it.
 */
export function mayLog(lastLogged: Map<string, number>, line: string, maxLines: number): boolean {
  const now = Date.now()
  if (now - (lastLogged.get(line) ?? -Infinity) < WARNING_INTERVAL_MS) return false
  if (lastLogged.size >= maxLines) lastLogged.clear()
  lastLogged.set(line, now)
  return true
}

/**
 * Logs why the actor key pairs could not be loaded, each distinct line at most
 * once per `WARNING_INTERVAL_MS`. Only `ActorKeyDecryptionError` messages are
 * logged in full: any other error is reduced to its name, with no stack, so
 * nothing read from the stored key can reach the log.
 */
export function logKeyPairsFailure(strapi: Core.Strapi, error: unknown): void {
  const line =
    error instanceof ActorKeyDecryptionError
      ? error.message
      : `[fediverse] the actor key pairs could not be loaded (${error instanceof Error ? error.name : 'unknown error'})`
  if (!mayLog(lastKeyPairsFailureLog, line, KEY_PAIRS_FAILURE_LINES_MAX)) return
  strapi.log.error(`${line} Repeats are held back for a minute.`)
}

/**
 * Logs a failed delivery attempt, each distinct activity and reason at most once per
 * `WARNING_INTERVAL_MS`. A dead server fails once per follower and retry, so an
 * unthrottled line would fill the log. Only the HTTP status or the error's name
 * is written, never the remote server's answer, which is untrusted text.
 */
export function logDeliveryFailure(
  log: Logger,
  error: Error,
  activityId: string | undefined
): void {
  const reason = error instanceof SendActivityError ? `HTTP ${error.statusCode}` : error.name
  const line = `[fediverse] delivery of ${activityId ?? '(unknown activity)'} failed (${reason}); Fedify retries it with backoff. Repeats are held back for a minute.`
  if (mayLog(lastDeliveryFailureLog, line, DELIVERY_FAILURE_LINES_MAX)) log.error(line)
}

/** The actor has no usable key pair; the cause is logged by `logKeyPairsFailure`. */
export class ActorKeyUnavailableError extends Error {
  constructor() {
    super('[fediverse] the actor has no usable key pair')
    this.name = 'ActorKeyUnavailableError'
  }
}

/** Whether `error` comes from an actor key that cannot be loaded; the cause is logged by `logKeyPairsFailure`. */
export function isActorKeyFailure(error: unknown): boolean {
  return error instanceof ActorKeyUnavailableError || error instanceof ActorKeyDecryptionError
}
