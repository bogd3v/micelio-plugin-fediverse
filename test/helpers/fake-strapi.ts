/**
 * A Strapi that answers what a test says, for values a real database cannot hold: each answer is
 * the value the call resolves to, and a list under `queue` is consumed one call at a time.
 */
import { vi } from 'vitest'

import { SITE_UID } from '../../server/src/constants/uids'

type Calls = Partial<
  Record<
    'findOne' | 'findMany' | 'findFirst' | 'create' | 'update' | 'updateMany' | 'deleteMany',
    unknown
  >
>

/** Hands out `values` in order, then keeps giving the last one. */
export function queue(...values: unknown[]) {
  return { queued: [...values] }
}

function next(answer: unknown): unknown {
  if (typeof answer !== 'object' || answer === null || !('queued' in answer)) return answer
  const values = (answer as { queued: unknown[] }).queued
  return values.length > 1 ? values.shift() : values[0]
}

function repository(calls: Calls) {
  const answering = (name: keyof Calls, otherwise: unknown) => async () =>
    name in calls ? next(calls[name]) : otherwise
  return {
    findOne: answering('findOne', null),
    findMany: answering('findMany', []),
    findFirst: answering('findFirst', null),
    create: vi.fn(answering('create', null)),
    update: answering('update', null),
    updateMany: answering('updateMany', { count: 0 }),
    deleteMany: answering('deleteMany', { count: 0 }),
    delete: answering('update', null),
    count: async () => 0,
  }
}

/** A query builder that takes every clause and resolves to the next answer of its table. */
function builder(answer: () => unknown): object {
  const chain: object = new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'then'
          ? (resolve: (value: unknown) => void) => resolve(answer())
          : () => chain,
    }
  )
  return chain
}

export interface Fake {
  /** `db.query(uid)`, by uid. The default site is answered unless the test says otherwise. */
  db?: Record<string, Calls>
  /** `documents(uid)`, by uid. */
  documents?: Record<string, Calls>
  /** The rows of a raw query, by table (the table of a uid is the uid). */
  tables?: Record<string, unknown>
  /** `plugin(name).service(service)`, by `name.service`. */
  plugins?: Record<string, unknown>
  /** `service(uid)`, by uid. */
  services?: Record<string, unknown>
  config?: Record<string, unknown>
  store?: unknown
  /** The `site` relation of a model's metadata. */
  siteRelation?: unknown
}

const SITE = { id: 1, documentId: 'site' }

export function fakeStrapi(fake: Fake = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
  const repositories = new Map<string, ReturnType<typeof repository>>()
  const documents = new Map<string, ReturnType<typeof repository>>()
  const lifecycles: Record<string, (event: object) => unknown>[] = []
  const of = (
    cache: Map<string, ReturnType<typeof repository>>,
    uid: string,
    calls: Calls | undefined
  ) => {
    const known = cache.get(uid) ?? repository(calls ?? (uid === SITE_UID ? { findOne: SITE } : {}))
    cache.set(uid, known)
    return known
  }
  const attributes = new Proxy(
    {},
    {
      get: (_target, name) => (name === 'site' ? fake.siteRelation : { columnName: String(name) }),
    }
  )
  const connection = Object.assign(
    (table: string) => {
      const name = table.split(' ')[0] ?? table
      return builder(() => next(fake.tables?.[name] ?? []))
    },
    { raw: () => ({}) }
  )
  const i18n = { getDefaultLocale: async () => 'en', find: async () => [{ code: 'en' }] }
  const strapi = {
    log,
    db: {
      query: (uid: string) => of(repositories, uid, fake.db?.[uid]),
      metadata: {
        has: () => false,
        get: (uid: string) => ({ tableName: uid, attributes }),
      },
      connection,
      lifecycles: {
        subscribe: (handlers: Record<string, (event: object) => unknown>) => {
          lifecycles.push(handlers)
          return () => {}
        },
      },
    },
    documents: (uid: string) => of(documents, uid, fake.documents?.[uid]),
    plugin: (name: string) => ({
      service: (service: string) =>
        fake.plugins?.[`${name}.${service}`] ?? (name === 'i18n' ? i18n : {}),
    }),
    service: (uid: string) => fake.services?.[uid] ?? {},
    get: () => ({}),
    config: { get: (key: string) => fake.config?.[key] },
    store: () => ({ get: async () => next(fake.store ?? null), set: async () => {} }),
    contentType: () => ({ attributes: {} }),
  }
  return { strapi: strapi as never, log, lifecycles, repositories }
}
