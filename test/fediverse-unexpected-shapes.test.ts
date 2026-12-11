/**
 * What the plugin does with a value that does not have the shape its source promises: a row, a
 * setting or a service answer. It is refused where it used to be read wrongly.
 */
import { generateCryptoKeyPair, exportJwk } from '@fedify/fedify'
import { describe, expect, it, vi } from 'vitest'

import {
  ARTICLE_UID,
  COMMENT_UID,
  FEDERATED_ARTICLE_UID,
  FOLLOWER_UID,
  GLOBAL_UID,
  INTERACTION_UID,
  SITE_UID,
} from '../server/src/constants/uids'
import pluginPage from '../server/src/controllers/plugin-page'
import { getActorProfile, getActorUsername } from '../server/src/services/actor-profile'
import { listActorSites } from '../server/src/services/actor-sites'
import { frontendDefaultLocale, getDefaultLocale } from '../server/src/services/articles'
import { ensureIdentifiers } from '../server/src/services/cut-over'
import { adoptDefaultSite, migrateStoredArticles } from '../server/src/services/default-site'
import { registerExportSection } from '../server/src/services/export-section'
import * as federated from '../server/src/services/federated-articles'
import * as followers from '../server/src/services/followers'
import { recordInteraction, removeInteraction } from '../server/src/services/interactions'
import {
  encryptStoredActorKeys,
  getActorKeyPairs,
  verifyStoredActorKey,
} from '../server/src/services/keys'
import { getObjectType } from '../server/src/services/object-type'
import { registerPermissionActions } from '../server/src/services/permissions'
import { createContext } from '../server/src/services/publisher'
import { findReplyParent, findStoredReply, storeReply } from '../server/src/services/replies'
import { loadReplyComment, resolveReplyTarget } from '../server/src/services/reply-notes'
import { subscribeReplies } from '../server/src/services/reply-publisher'
import { mountSiteLockProblems, siteLocks } from '../server/src/services/site-lock'
import { registerActorSection } from '../server/src/services/site-section'
import { resolveSite, siteOfRequest, siteRowId } from '../server/src/services/sites'
import { rankArticles, replyCountsByStatus, statsForArticles } from '../server/src/services/stats'
import { isConfiguredLocale } from '../server/src/utils/configured-locale'
import { createFederationBackend } from '../server/src/utils/federation-backend'
import { encryptText } from '../server/src/utils/key-encryption'
import { fakeStrapi, queue, type Fake } from './helpers/fake-strapi'
import { required } from './helpers/required'

type Strapi = ReturnType<typeof fakeStrapi>['strapi']

const ENCRYPTION_KEY = 'a test key'
const FOLLOWER = { documentId: 'f1', actorId: 'https://remote.test/users/a' }
const ARTICLE = {
  documentId: 'a1',
  title: 'Title',
  slug: 'title',
  locale: 'en',
  publishedAt: '2026-01-01T00:00:00.000Z',
}
const COMMENT = {
  id: 1,
  documentId: 'c1',
  content: 'text',
  createdAt: '2026-01-01T00:00:00.000Z',
  isAdminComment: true,
  authorId: '1',
  related: `${ARTICLE_UID}:a1`,
  threadOf: {
    fediverseUri: 'https://remote.test/notes/1',
    authorId: 'https://remote.test/users/a',
  },
}
const FEDERATED = {
  id: 1,
  documentId: 'r1',
  articleDocumentId: 'a1',
  status: 'failed',
  createSentAt: null,
  lastActivityAt: null,
  lastActivityType: null,
  attempts: 1,
  lastError: null,
}
const RELATION = {
  joinTable: { name: 'link', joinColumn: { name: 'a' }, inverseJoinColumn: { name: 'b' } },
}
const NO_REPLIES: Fake = { siteRelation: RELATION }

const incomingReply = {
  uri: 'https://remote.test/notes/2',
  inReplyTo: 'https://elsewhere.test/1',
  contentHtml: '<p>hello</p>',
  actorId: 'https://remote.test/users/a',
  handle: null,
  name: null,
  avatar: null,
}
const replyContext = { actorUsernames: ['blog'], parseArticleUri: () => null }

/** The export section as the core would hold it. */
function exportSection(fake: Fake) {
  const registerExport = vi.fn()
  const { strapi } = fakeStrapi({
    ...fake,
    plugins: { 'micelio.extensions': { registerExportSection: registerExport } },
  })
  registerExportSection(strapi)
  return required(registerExport.mock.calls[0])[0] as {
    write(site: object): AsyncIterable<unknown>
    read(site: object, entries: object[]): Promise<unknown>
  }
}

async function drain(entries: AsyncIterable<unknown>): Promise<void> {
  for await (const entry of entries) void entry
}

/** A stored actor key whose private part decrypts to something that is no JWK. */
async function badStoredKey(): Promise<Fake> {
  const pair = await generateCryptoKeyPair('RSASSA-PKCS1-v1_5')
  return {
    config: { 'admin.secrets.encryptionKey': ENCRYPTION_KEY },
    store: [
      {
        name: 'main-key',
        publicJwk: await exportJwk(pair.publicKey),
        privateJwk: encryptText('"no key"', ENCRYPTION_KEY),
      },
    ],
  }
}

/** Reply publishing, up to the check of the author's permission. */
function replyTarget(services: Record<string, unknown>) {
  const { strapi } = fakeStrapi({
    documents: { [ARTICLE_UID]: { findOne: ARTICLE } },
    services,
  })
  return resolveReplyTarget(strapi, COMMENT)
}

const adminUsers = (user: unknown) => ({ findOne: async () => user })

const refused: [string, Fake, (strapi: Strapi) => unknown, RegExp][] = [
  [
    'the rows of a follower',
    { db: { [FOLLOWER_UID]: { findMany: [{}] } } },
    (s) => followers.removeFollower(s, FOLLOWER.actorId, 'site'),
    /the rows of a follower/,
  ],
  [
    'an updated follower',
    { db: { [FOLLOWER_UID]: { findMany: [FOLLOWER], update: {} } } },
    (s) => followers.recordFollower(s, { actorId: FOLLOWER.actorId }, 'site'),
    /an updated follower/,
  ],
  [
    'a created follower',
    { db: { [FOLLOWER_UID]: { findMany: [], create: {} } } },
    (s) => followers.recordFollower(s, { actorId: FOLLOWER.actorId }, 'site'),
    /a created follower/,
  ],
  [
    'the blocked actors',
    { db: { [FOLLOWER_UID]: { findMany: [null] } } },
    (s) => followers.countFollowers(s, { site: 'site' }),
    /the blocked actors/,
  ],
  [
    'the followers',
    { db: { [FOLLOWER_UID]: { findMany: [{ documentId: 'f1' }] } } },
    (s) => followers.listFollowers(s, { blocked: true, site: 'site' }),
    /the followers: 0\.actorId/,
  ],
  [
    'the follower list',
    { db: { [FOLLOWER_UID]: { findMany: [FOLLOWER] } } },
    (s) => followers.listFollowerRows(s, 'site'),
    /the follower list: 0\.createdAt/,
  ],
  [
    'a follower to block',
    { db: { [FOLLOWER_UID]: { findOne: {} } } },
    (s) => followers.setActorBlocked(s, 'f1', true, 'site'),
    /a follower:/,
  ],
  [
    'a federated article row',
    { db: { [FEDERATED_ARTICLE_UID]: { findOne: {} } } },
    (s) => federated.findFederatedArticle(s, 'a1', 'site'),
    /a federated article row/,
  ],
  [
    'the failed rows',
    { db: { [FEDERATED_ARTICLE_UID]: { findMany: [{ ...FEDERATED, status: 'lost' }] } } },
    (s) => federated.listFailedRows(s, 5, 'site'),
    /the failed rows: 0\.status/,
  ],
  [
    'the sites of a federated article',
    { db: { [FEDERATED_ARTICLE_UID]: { findMany: [null] } } },
    (s) => federated.findFederatedSites(s, 'a1'),
    /the sites of a federated article/,
  ],
  [
    'the state of a federated article',
    { db: { [FEDERATED_ARTICLE_UID]: { findOne: {} } } },
    (s) => federated.isFederated(s, 'a1', 'site'),
    /the state of a federated article/,
  ],
  [
    'the row of an activity to send',
    { db: { [FEDERATED_ARTICLE_UID]: { findOne: {} } } },
    (s) => federated.recordSend(s, 'a1', 'Update', undefined, 'site'),
    /the row of an activity to send/,
  ],
  [
    'a created federated article',
    { db: { [FEDERATED_ARTICLE_UID]: { create: {}, findMany: [FEDERATED] } } },
    (s) => federated.recordSend(s, 'a1', 'Create', undefined, 'site'),
    /a created federated article/,
  ],
  [
    'the duplicates of a federated article',
    { db: { [FEDERATED_ARTICLE_UID]: { create: FEDERATED, findMany: [{}] } } },
    (s) => federated.recordSend(s, 'a1', 'Create', undefined, 'site'),
    /the rows of a federated article/,
  ],
  [
    'the row of a failed delivery',
    { db: { [FEDERATED_ARTICLE_UID]: { findOne: {} } } },
    (s) =>
      federated.recordDeliveryFailure(
        s,
        'a1',
        'Create',
        { attempts: 1, abandoned: false, error: 'no' },
        'site'
      ),
    /the row of a failed delivery/,
  ],
  [
    'the rows found by the migration of the store key',
    { db: { [FEDERATED_ARTICLE_UID]: { findMany: [{}] } }, store: { a1: true } },
    (s) => federated.migrateFederatedArticles(s, 'site'),
    /the migrated rows/,
  ],
  [
    'a created interaction',
    { db: { [INTERACTION_UID]: { create: {} } } },
    (s) =>
      recordInteraction(
        s,
        { type: 'like', actorId: FOLLOWER.actorId, articleDocumentId: 'a1' },
        'site'
      ),
    /a created interaction/,
  ],
  [
    'the rows of an interaction',
    { db: { [INTERACTION_UID]: { create: { id: 1, documentId: 'i1' }, findMany: [{}] } } },
    (s) =>
      recordInteraction(
        s,
        { type: 'like', actorId: FOLLOWER.actorId, articleDocumentId: 'a1' },
        'site'
      ),
    /the rows of an interaction/,
  ],
  [
    'the interaction to remove',
    { db: { [INTERACTION_UID]: { findOne: {} } } },
    (s) =>
      removeInteraction(
        s,
        { type: 'like', actorId: FOLLOWER.actorId, articleDocumentId: 'a1' },
        'site'
      ),
    /the interaction to remove/,
  ],
  [
    'the default site',
    { db: { [SITE_UID]: { findOne: {} } } },
    (s) => resolveSite(s),
    /the default site/,
  ],
  [
    'the site of a slug',
    { db: { [SITE_UID]: { findOne: {} } } },
    (s) => siteOfRequest(s, { query: { site: 'blog' } }),
    /the site of a slug/,
  ],
  [
    'a row of a site',
    { db: { [SITE_UID]: { findOne: {} } } },
    (s) => siteRowId(s, 'site'),
    /a row of a site/,
  ],
  [
    'the sites of the actors',
    { db: { [SITE_UID]: { findMany: [{}] } } },
    (s) => listActorSites(s),
    /the sites of the actors/,
  ],
  [
    'the actor section of a site',
    { db: { [SITE_UID]: { findMany: [{ documentId: 'site' }], findOne: 5 } } },
    (s) => ensureIdentifiers(s),
    /the actor section of a site/,
  ],
  [
    'the sites whose keys are sealed',
    { db: { [SITE_UID]: { findMany: [{}] } } },
    (s) => encryptStoredActorKeys(s),
    /the sites:/,
  ],
  [
    'the locales',
    { plugins: { 'i18n.locales': { find: async () => [{}] } } },
    (s) => isConfiguredLocale(s, 'en'),
    /the locales/,
  ],
  [
    'the default locale',
    { plugins: { 'i18n.locales': { getDefaultLocale: async () => null } } },
    (s) => getDefaultLocale(s),
    /the default locale/,
  ],
  ['server.url', { config: { 'server.url': 5 } }, async (s) => createContext(s), /server\.url/],
  [
    'database.connection on PostgreSQL',
    { config: { 'database.connection': { client: 'postgres', connection: () => ({}) } } },
    async (s) => createFederationBackend(s),
    /database\.connection/,
  ],
  [
    'the permission service of the admin',
    {},
    (s) => registerPermissionActions(s),
    /the admin permission service/,
  ],
  ['the component registry', {}, async (s) => registerActorSection(s), /the component registry/],
  [
    'a write of a site',
    {},
    async (s) =>
      siteLocks(s)(
        { uid: SITE_UID, action: 'update', params: { documentId: 'site', data: 'x' } } as never,
        async () => ({}) as never
      ),
    /a write of a site/,
  ],
  [
    'the username of a site',
    { db: { [SITE_UID]: { findOne: 5 } } },
    async (s) =>
      siteLocks(s)(
        {
          uid: SITE_UID,
          action: 'update',
          params: { documentId: 'site', data: { fediverse: { username: 'new' } } },
        } as never,
        async () => ({}) as never
      ),
    /the username of a site/,
  ],
  [
    'the identifier of a site',
    { db: { [SITE_UID]: { findOne: 5 } } },
    async (s) =>
      siteLocks(s)(
        {
          uid: SITE_UID,
          action: 'update',
          params: { documentId: 'site', data: { section_fediverse_actor: { identifier: 'a' } } },
        } as never,
        async () => ({}) as never
      ),
    /the identifier of a site/,
  ],
  [
    'a comment',
    { db: { [COMMENT_UID]: { findOne: {} } } },
    (s) => loadReplyComment(s, { id: 1 }),
    /a comment/,
  ],
  [
    'a stored reply',
    { documents: { [COMMENT_UID]: { findFirst: {} } } },
    (s) => findStoredReply(s, 'https://remote.test/notes/1'),
    /a stored reply/,
  ],
  [
    'a moderator reply',
    { documents: { [COMMENT_UID]: { findFirst: queue(null, {}) } } },
    (s) => findReplyParent(s, 'https://elsewhere.test/1', replyContext),
    /a moderator reply/,
  ],
  [
    'a created reply',
    { documents: { [COMMENT_UID]: { create: {} } } },
    (s) => storeReply(s, incomingReply, { articleId: 'a1', parentDocumentId: null }, replyContext),
    /a created reply/,
  ],
  [
    'the followers to import over',
    {},
    () =>
      exportSection({ db: { [FOLLOWER_UID]: { findMany: [{}] } } }).read({ documentId: 'site' }, [
        {
          path: 'followers.json',
          body: JSON.stringify({ followers: [{ actorId: FOLLOWER.actorId, blocked: false }] }),
        },
      ]),
    /the followers to import over/,
  ],
  [
    'the followers to export',
    {},
    () => drain(exportSection({ db: { [FOLLOWER_UID]: { findMany: [{}] } } }).write({})),
    /the followers to export/,
  ],
  [
    'an archive that holds no object',
    {},
    () => exportSection({}).read({}, [{ path: 'followers.json', body: 'null' }]),
    /does not hold a list of followers/,
  ],
  [
    'the site relation of the interactions',
    { siteRelation: {} },
    (s) => statsForArticles(s, ['a1'], 'site'),
    /the site relation of the interactions/,
  ],
  [
    'the reply counts by status',
    { ...NO_REPLIES, tables: { [COMMENT_UID]: [{}] } },
    (s) => replyCountsByStatus(s, 'a1', 'site'),
    /the reply counts by status/,
  ],
  [
    'the published articles',
    { ...NO_REPLIES, tables: { [ARTICLE_UID]: [{}] } },
    (s) => statsForArticles(s, ['a1'], 'site'),
    /the published articles/,
  ],
  [
    'the interaction counts',
    { ...NO_REPLIES, tables: { [INTERACTION_UID]: [{}] } },
    (s) => statsForArticles(s, ['a1'], 'site'),
    /the interaction counts/,
  ],
  [
    'the reply counts',
    { ...NO_REPLIES, tables: { [COMMENT_UID]: [{}] } },
    (s) => statsForArticles(s, ['a1'], 'site'),
    /the reply counts:/,
  ],
  [
    'the ranked articles',
    { ...NO_REPLIES, tables: { [ARTICLE_UID]: queue([{}], [{ total: 1 }]) } },
    (s) =>
      rankArticles(
        s,
        { page: 1, pageSize: 5, locale: 'en', category: undefined, tag: undefined, search: '' },
        'site'
      ),
    /the ranked articles/,
  ],
  [
    'the ranking total',
    { ...NO_REPLIES, tables: { [ARTICLE_UID]: queue([], [{ total: {} }]) } },
    (s) =>
      rankArticles(
        s,
        { page: 1, pageSize: 5, locale: 'en', category: undefined, tag: undefined, search: '' },
        'site'
      ),
    /the ranking total/,
  ],
  [
    'the articles of a filtered ranking',
    { ...NO_REPLIES, db: { [ARTICLE_UID]: { findMany: [{}] } } },
    (s) =>
      rankArticles(
        s,
        { page: 1, pageSize: 5, locale: 'en', category: 'news', tag: undefined, search: '' },
        'site'
      ),
    /the filtered articles/,
  ],
  [
    'the article titles of the failures page',
    {
      db: {
        [FEDERATED_ARTICLE_UID]: { findMany: [FEDERATED] },
        [ARTICLE_UID]: { findMany: [{}] },
      },
    },
    (s) =>
      pluginPage({ strapi: s }).failures({
        state: { userAbility: { can: () => true } },
        query: {},
        params: { documentId: 'a1' },
      } as never),
    /the article titles/,
  ],
  [
    'the admin user service',
    {},
    () => replyTarget({ 'admin::user': {} }),
    /the admin user service/,
  ],
  [
    'the permission engine of the admin',
    {},
    () => replyTarget({ 'admin::user': adminUsers({}), 'admin::permission': {} }),
    /the admin permission engine/,
  ],
  [
    'the ability of an admin user',
    {},
    () =>
      replyTarget({
        'admin::user': adminUsers({}),
        'admin::permission': { engine: { generateUserAbility: async () => ({}) } },
      }),
    /the ability of an admin user/,
  ],
]

/** What the old code read as "not set": none of it is refused. */
describe('A null where a value may be left out', () => {
  it('is not set: the connection string and the schema of PostgreSQL', async () => {
    const connection = { connectionString: null, host: '127.0.0.1', schema: null }
    const { strapi } = fakeStrapi({
      config: { 'database.connection': { client: 'postgres', connection } },
    })

    const backend = createFederationBackend(strapi)

    expect(backend.kind).toBe('postgres')
    await backend.close()
  })

  it.each([
    ['an update with no data', 'update', { documentId: 'site', data: null }],
    ['an update with no documentId', 'update', { documentId: null, data: {} }],
    ['a create with no data', 'create', { data: null }],
  ])('leaves the locks nothing to judge: %s', async (_name, action, params) => {
    const { strapi } = fakeStrapi()
    const next = vi.fn(async () => ({}) as never)

    await siteLocks(strapi)({ uid: SITE_UID, action, params } as never, next)

    expect(next).toHaveBeenCalledOnce()
  })

  it('still answers a lock as a problem detail: a refusal with no message', async () => {
    const ctx = {
      status: 400,
      type: '',
      body: {
        error: { name: 'SiteLockedError', message: null, details: { code: 'username-locked' } },
      },
    }

    await mountSiteLockProblems()(ctx, async () => {})

    expect(ctx.status).toBe(409)
  })
})

describe('A value without the shape its source promises', () => {
  it.each(refused)('is refused: %s', async (_name, fake, call, message) => {
    const { strapi } = fakeStrapi(fake)

    await expect((async () => call(strapi))()).rejects.toThrow(message)
  })

  it.each([
    ['the rows to give the default site', { findOne: { id: 1, documentId: 'site' } }, [{}]],
    ['the default site adopted at boot', { findOne: {} }, []],
  ])('stops the boot step: %s', async (_name, site, rows) => {
    const { strapi } = fakeStrapi({
      db: { [SITE_UID]: site, 'plugin::fediverse.follower': { findMany: rows } },
    })

    await expect(adoptDefaultSite(strapi)).rejects.toMatchObject({ name: 'ZodError' })
  })

  it('stops the migration of the stored articles: the default site', async () => {
    const { strapi } = fakeStrapi({ db: { [SITE_UID]: { findOne: {} } } })

    await expect(migrateStoredArticles(strapi)).rejects.toMatchObject({ name: 'ZodError' })
  })

  it.each([
    ['loading the keys', getActorKeyPairs],
    ['verifying the key', verifyStoredActorKey],
  ])('is refused when %s: a decrypted private key that is no JWK', async (_name, call) => {
    const { strapi } = fakeStrapi(await badStoredKey())

    await expect(call(strapi, 'site')).rejects.toThrow('the decrypted actor key is not a JWK')
  })

  it('does not take an admin user that is no object for one that may moderate', async () => {
    const may = { engine: { generateUserAbility: async () => ({ can: () => true }) } }

    await expect(
      replyTarget({ 'admin::user': adminUsers('someone'), 'admin::permission': may })
    ).resolves.toBeNull()
  })

  it('does not federate a reply of a comment that is related to nothing', async () => {
    const { strapi } = fakeStrapi()

    await expect(resolveReplyTarget(strapi, { ...COMMENT, related: null })).resolves.toBeNull()
  })

  it('is refused before a delete: the replies about to be deleted', async () => {
    const { strapi, lifecycles } = fakeStrapi({ db: { [COMMENT_UID]: { findMany: [{}] } } })
    subscribeReplies(strapi)

    await expect(
      required(lifecycles[0]?.beforeDelete)({ params: { where: { id: 1 } } })
    ).rejects.toThrow(/the replies about to be deleted/)
  })

  it('is refused and logged after a bulk write: the federated replies', async () => {
    const { strapi, lifecycles, log } = fakeStrapi({ db: { [COMMENT_UID]: { findMany: [{}] } } })
    subscribeReplies(strapi)

    required(lifecycles[0]?.afterUpdateMany)({ params: { data: { removed: true } } })

    await vi.waitFor(() => {
      expect(log.error).toHaveBeenCalledWith('[fediverse] federating a reply failed: TypeError')
    })
  })

  it('is not read as the profile of the actor: a site', async () => {
    const { strapi, log } = fakeStrapi({ documents: { [SITE_UID]: { findFirst: { name: 5 } } } })

    await getActorUsername(strapi)

    expect(log.warn).toHaveBeenCalledWith(
      '[fediverse] failed to load the site for actor profile',
      expect.anything()
    )
  })

  it('is not read as the profile of the actor: the global settings', async () => {
    const { strapi, log } = fakeStrapi({
      documents: { [GLOBAL_UID]: { findFirst: { siteName: 5 } } },
    })

    await expect(getActorProfile(strapi, 'https://cms.test/')).resolves.toMatchObject({
      name: 'Micelio',
    })
    expect(log.warn).toHaveBeenCalledWith(
      '[fediverse] failed to load global settings for actor profile',
      expect.anything()
    )
  })

  it('is not read as the object type of a site', async () => {
    const { strapi, log } = fakeStrapi({ documents: { [SITE_UID]: { findOne: 'article' } } })

    await expect(getObjectType(strapi, 'site')).resolves.toBe('note')
    expect(log.warn).toHaveBeenCalledOnce()
  })

  it('is not read as the default locale of a site', async () => {
    const { strapi } = fakeStrapi({ documents: { [SITE_UID]: { findOne: { defaultLocale: 5 } } } })

    await expect(frontendDefaultLocale(strapi, 'site')).resolves.toBe('en')
  })

  it('is not turned into a problem detail: a refused write with a code no lock has', async () => {
    const ctx = {
      status: 400,
      type: '',
      body: { error: { name: 'SiteLockedError', details: { code: 'something-else' } } },
    }

    await mountSiteLockProblems()(ctx, async () => {})

    expect(ctx.status).toBe(400)
  })
})
