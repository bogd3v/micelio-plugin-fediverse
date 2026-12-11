/**
 * What the plugin does with a value of the wrong shape from Fedify, a remote server or the admin:
 * the actor it looks up, the document it extends, a route's answer and a sibling plugin's `apis`.
 */
import type * as Vocab from '@fedify/fedify/vocab'
import { Note, Person } from '@fedify/fedify/vocab'
import { afterEach, describe, expect, it, vi } from 'vitest'

import adminPlugin from '../admin/src/index'
import { checksSchema } from '../admin/src/page-state'
import {
  articleFederationSchema,
  federateResultSchema,
  interpretPostResponse,
  interpretResponse,
} from '../admin/src/state'
import { AttributedPerson } from '../server/src/attributed-actor'
import { FOLLOWER_UID, SITE_UID } from '../server/src/constants/uids'
import { registerActorDispatchers } from '../server/src/federation/actor-dispatchers'
import { registerInboxListeners } from '../server/src/federation/inbox-listeners'
import { fakeStrapi } from './helpers/fake-strapi'
import { required } from './helpers/required'

// A handle is asked of the remote server: no test calls one.
vi.mock('@fedify/fedify/vocab', async (original) => ({
  ...(await original<typeof Vocab>()),
  getActorHandle: async () => '@someone@remote.test',
}))
vi.mock('../admin/src/components/FederationPanel', () => ({ FederationPanel: () => null }))

const ACTOR = 'https://remote.test/users/a'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('A remote value without the shape of what it stands for', () => {
  it('keeps no name of an object that answers at the id of a follower and is no actor', async () => {
    const stored = { documentId: 'f1', actorId: ACTOR }
    const { strapi, repositories } = fakeStrapi({
      db: {
        [SITE_UID]: {
          findOne: { id: 1, documentId: 'site' },
          findMany: [
            {
              documentId: 'site',
              isDefault: true,
              section_fediverse_actor: { identifier: 'blog' },
            },
          ],
        },
        [FOLLOWER_UID]: { findMany: [], create: stored },
      },
    })
    const listeners = new Map<string, (ctx: object, activity: object) => Promise<void>>()
    const setters = {
      on(type: { name: string }, listener: (ctx: object, activity: object) => Promise<void>) {
        listeners.set(type.name, listener)
        return setters
      },
      onError: () => setters,
    }
    registerInboxListeners({ setInboxListeners: () => setters } as never)

    await required(listeners.get('Follow'))(
      {
        data: { strapi },
        parseUri: () => ({ type: 'actor', identifier: 'blog' }),
        lookupObject: async () => new Note({ id: new URL(ACTOR), name: 'Not an actor' }),
      },
      { actorId: new URL(ACTOR), objectId: new URL('https://cms.test/fediverse/user/blog') }
    )

    expect(required(repositories.get(FOLLOWER_UID)).create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: '@someone@remote.test' }) as unknown,
    })
  })

  it('maps no handle in a context that has no request URL', async () => {
    let mapHandle: ((ctx: object, username: string) => Promise<unknown>) | undefined
    const dispatcher = {
      mapHandle(handler: typeof mapHandle) {
        mapHandle = handler
        return dispatcher
      },
      setKeyPairsDispatcher: () => dispatcher,
    }
    registerActorDispatchers({ setActorDispatcher: () => dispatcher } as never, async () => {
      throw new Error('not asked for')
    })

    await expect(required(mapHandle)({ data: {} }, 'blog')).resolves.toBeNull()
  })

  it.each([
    ['a document that is no object', 'not a document', {}],
    ['an expanded document without a node', ['not a node'], { format: 'expand' as const }],
  ])('leaves %s as Fedify built it', async (_name, built, options) => {
    vi.spyOn(Person.prototype, 'toJsonLd').mockResolvedValue(built)
    const actor = new AttributedPerson({ attributionDomains: ['example.com'] })

    await expect(actor.toJsonLd(options)).resolves.toEqual(built)
  })
})

describe('An admin answer without the shape of its route', () => {
  it.each([
    ['the state of an article', articleFederationSchema],
    ['the answer of "Federate now"', federateResultSchema],
    ['the diagnostics', checksSchema],
  ])('is a failed request: %s', (_name, schema) => {
    expect(interpretResponse<unknown>(200, '{}', schema)).toEqual({
      ok: false,
      status: 200,
      problem: undefined,
    })
  })

  it('is a refusal when a POST answers it', () => {
    expect(interpretPostResponse({}, federateResultSchema)).toEqual({
      ok: false,
      status: 0,
      problem: undefined,
    })
  })

  it.each([
    ['the Micelio plugin', 'micelio', { registerPage: 'no function' }],
    ['Content Manager', 'content-manager', { addEditViewSidePanel: 'no function' }],
  ])('calls nothing of %s that is no function', (_name, id, apis) => {
    const app = { getPlugin: (asked: string) => (asked === id ? { apis } : undefined) }

    expect(() => adminPlugin.bootstrap(app)).not.toThrow()
  })
})
