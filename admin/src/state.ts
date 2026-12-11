/** Pure logic of the federation panel: what to say about a state, free of React. */

import { z } from 'zod'

/** The federation state of one article, as `GET /fediverse-panel/articles/:documentId/federation` answers. */
export const articleFederationSchema = z.object({
  documentId: z.string(),
  state: z.enum(['never', 'created', 'updated', 'deleted', 'failed']),
  lastActivityType: z.enum(['Create', 'Update', 'Delete']).nullable(),
  lastActivityAt: z.string().nullable(),
  createSentAt: z.string().nullable(),
  attempts: z.number(),
  lastError: z.string().nullable(),
  counts: z.object({
    likes: z.number(),
    boosts: z.number(),
    repliesApproved: z.number(),
    repliesPending: z.number(),
  }),
  canFederate: z.discriminatedUnion('allowed', [
    z.object({ allowed: z.literal(true) }),
    z.object({
      allowed: z.literal(false),
      code: z.enum(['locale-not-federated', 'article-not-published']),
    }),
  ]),
})

/** The federation state of one article, as the panel reads it. */
export type ArticleFederation = z.infer<typeof articleFederationSchema>

/** What `POST …/federate` answers. */
export const federateResultSchema = z.object({
  activity: z.enum(['Create', 'Update']),
  queued: z.number(),
  skipped: z.number(),
})

/** What `POST …/federate` answered. */
export type FederateResult = z.infer<typeof federateResultSchema>

/** The colour family of the status badge. */
type Tone = 'neutral' | 'success' | 'danger'

/** How to present the state: message ids (see `translations/en.json`) and what to show with them. */
export interface StatusView {
  /** The headline. */
  messageId: string
  tone: Tone
  /** An explanation under the headline, if any. */
  detailId: string | null
  /** Whether to show when the last activity was queued. */
  showTime: boolean
  /** Whether to show `lastError`. */
  showError: boolean
}

const BY_STATE: Record<ArticleFederation['state'], StatusView> = {
  never: {
    messageId: 'fediverse.panel.state.never',
    tone: 'neutral',
    detailId: 'fediverse.panel.state.never.detail',
    showTime: false,
    showError: false,
  },
  created: {
    messageId: 'fediverse.panel.state.created',
    tone: 'success',
    detailId: null,
    showTime: true,
    showError: true,
  },
  updated: {
    messageId: 'fediverse.panel.state.updated',
    tone: 'success',
    detailId: null,
    showTime: true,
    showError: true,
  },
  deleted: {
    messageId: 'fediverse.panel.state.deleted',
    tone: 'neutral',
    detailId: null,
    showTime: true,
    showError: false,
  },
  failed: {
    messageId: 'fediverse.panel.state.failed',
    tone: 'danger',
    detailId: 'fediverse.panel.state.failed.detail',
    showTime: true,
    showError: true,
  },
}

/**
 * How the panel presents an article's state. Nothing here says "delivered": the backend only
 * knows an activity was queued, or that a delivery was given up on.
 */
export function statusView(federation: ArticleFederation): StatusView {
  const view = BY_STATE[federation.state]
  // A queued activity whose earlier attempts failed shows why, without calling it a failure yet.
  return view.showError && (federation.lastError === null || federation.lastError === undefined)
    ? { ...view, showError: false }
    : view
}

/** The hint under "Federate now": which activity it will send. */
export function federateHintId(federation: ArticleFederation): string {
  return federation.state === 'never' || federation.state === 'deleted'
    ? 'fediverse.panel.federate.create'
    : 'fediverse.panel.federate.update'
}

/** The message that says why "Federate now" is disabled, or `null` when it is available. */
export function blockedMessageId(federation: ArticleFederation): string | null {
  return federation.canFederate.allowed
    ? null
    : `fediverse.panel.blocked.${federation.canFederate.code}`
}

/** What a failed request means: show nothing, say federation is off, or offer a retry. */
export type FailureKind = 'hidden' | 'off' | 'error'

/** The fields of an RFC 9457 problem detail the panel reads. */
export interface Problem {
  code?: string
}

/** A response of the panel routes, read from its status and raw body. */
export type PanelResponse<T> =
  { ok: true; data: T } | { ok: false; status: number; problem: Problem | undefined }

/** An error body of the routes, as far as the panel reads it. */
const problemSchema = z.object({ code: z.string() })
/** Strapi's own error envelope (an expired session, a rate limit, an uncaught error) has no `code`. */
const envelopeSchema = z.object({ error: z.object({ status: z.number().min(400) }) })
/** A refusal as the `POST` client hands it over: a problem detail, told apart by its `status`. */
const refusalSchema = z.object({ status: z.number().min(400), code: z.unknown().optional() })

/**
 * Reads a response of the panel routes from its status and body text.
 *
 * @remarks
 * The admin fetch client turns an error body without an `error` member, which is what a problem
 * detail is, into a bare `FetchError` that carries only the status. So the panel asks for the body
 * as text, accepts every status, and reads the body itself.
 *
 * @param schema - The shape of the answer: a success body without it is a failed request. Anything
 * passes when omitted.
 */
export function interpretResponse<T>(
  status: number,
  body: string,
  schema: z.ZodType<T> = z.custom<T>()
): PanelResponse<T> {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // Koa's plain "Not Found" for a route that does not exist is not JSON.
    return { ok: false, status, problem: undefined }
  }
  if (status >= 200 && status < 300) return readData(parsed, schema, status)
  return { ok: false, status, problem: problemSchema.safeParse(parsed).data }
}

/**
 * Reads the answer of a `POST` through the admin fetch client.
 *
 * @remarks
 * Unlike its `get`, the client's `post` takes no `responseType`: it parses the body itself and
 * returns only `{ data }`, with no status. With every status accepted, a refusal arrives as the
 * parsed problem detail, which tells itself apart by its `status` (an error) and `code`. A body
 * that is not JSON makes the client throw, which the caller treats as a refusal with no code.
 *
 * @param schema - The shape of the answer: a body without it is a failed request, with the status
 * `0` since the client gave none. Anything passes when omitted.
 */
export function interpretPostResponse<T>(
  data: unknown,
  schema: z.ZodType<T> = z.custom<T>()
): PanelResponse<T> {
  const envelope = envelopeSchema.safeParse(data)
  if (envelope.success) {
    return { ok: false, status: envelope.data.error.status, problem: undefined }
  }
  const refusal = refusalSchema.safeParse(data)
  if (refusal.success) {
    return {
      ok: false,
      status: refusal.data.status,
      problem: problemSchema.safeParse(data).data,
    }
  }
  return readData(data, schema, 0)
}

/**
 * What a failed request means for the panel. A `404` with no problem `code` comes from Strapi, not
 * from the route: federation is turned off, the route does not exist.
 */
export function classifyFailure(problem: Problem | undefined, status: number): FailureKind {
  if (problem?.code === 'article-not-found' || problem?.code === 'forbidden') return 'hidden'
  if (status === 404 && (problem?.code === null || problem?.code === undefined)) return 'off'
  return 'error'
}

/** The message that explains a problem `code` to the editor; unknown codes get a generic one. */
export function problemMessageId(code: string | undefined): string {
  const known = [
    'forbidden',
    'article-not-found',
    'article-not-published',
    'locale-not-federated',
    'queue-unavailable',
    'follower-not-found',
    'not-failed',
  ]
  return code !== null && code !== undefined && known.includes(code)
    ? `fediverse.panel.problem.${code}`
    : 'fediverse.panel.problem.unknown'
}

function readData<T>(data: unknown, schema: z.ZodType<T>, status: number): PanelResponse<T> {
  const read = schema.safeParse(data)
  return read.success ? { ok: true, data: read.data } : { ok: false, status, problem: undefined }
}
