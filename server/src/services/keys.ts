import type { Core } from '@strapi/strapi'

import { generateCryptoKeyPair, importJwk } from '@fedify/fedify'
import { z } from 'zod'

import { SITE_UID } from '../constants/uids'
import {
  decryptText,
  encryptText,
  isEncryptedEnvelope,
  type EncryptedEnvelope,
} from '../utils/key-encryption'
import { isRecord, readAs } from '../utils/shape'
import { resolveSite } from './sites'

type PluginStore = Awaited<ReturnType<Core.Strapi['store']>>

/**
 * Plugin store key the actor key was kept under before the sites: one entry for the one actor.
 * Each site has its own entry now, `keyPairs:<site documentId>`. This one is read only to copy it
 * to the default site's (`services/default-site.ts`), and stays in the store for one release line so
 * a rollback still finds it.
 */
const LEGACY_STORE_KEY = 'keyPairs'

/** The plugin store key of a site's actor key. */
function storeKey(site: string): string {
  return `${LEGACY_STORE_KEY}:${site}`
}

interface StoredKeyPair {
  /**
   * Stable fragment name for the key id. Fedify assigns the actual key id
   * (`<actorUri>#main-key`, `<actorUri>#key-2`, ...) from the array order,
   * so this is informational only.
   */
  name: string
  publicJwk: JsonWebKey
  /** Encrypted with `ENCRYPTION_KEY`; plain only when written without a key (outside production). */
  privateJwk: JsonWebKey | EncryptedEnvelope
  algorithm: string
  generatedAt: string
}

interface ActorKeyPairResult {
  publicKey: CryptoKey
  privateKey: CryptoKey
}

/**
 * Algorithm of a newly generated pair. RSA is what HTTP signatures need: Fedify
 * signs requests with the first RSASSA-PKCS1-v1_5 key (`docs/security/keys.md`).
 */
const NEW_KEY_ALGORITHM = 'RSASSA-PKCS1-v1_5'

const siteRefsSchema = z.array(z.object({ documentId: z.string() }))

function isStoredKeyPairs(value: unknown): value is StoredKeyPair[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (entry: unknown) =>
        isRecord(entry) &&
        typeof entry.name === 'string' &&
        entry.publicJwk !== null &&
        entry.publicJwk !== undefined &&
        entry.privateJwk !== null &&
        entry.privateJwk !== undefined
    )
  )
}

/**
 * Imports a stored JWK with the algorithm its own `kty` (and `crv`) names,
 * through Fedify's `importJwk`, so a stored Ed25519 pair loads like an RSA one.
 *
 * @remarks
 * Fedify takes an RSA JWK only with `alg: "RS256"`, which WebCrypto always
 * writes on export. A stored RSA JWK without `alg` was accepted when the import
 * hard-coded RSASSA-PKCS1-v1_5 with SHA-256, so it keeps loading as `RS256`.
 *
 * @throws `TypeError` for a key type Fedify does not support.
 */
async function importStoredJwk(jwk: JsonWebKey, type: 'public' | 'private'): Promise<CryptoKey> {
  return importJwk(
    jwk.kty === 'RSA' && (jwk.alg === null || jwk.alg === undefined)
      ? { ...jwk, alg: 'RS256' }
      : jwk,
    type
  )
}

/** Whether a value is a key in JWK form, as far as the import needs it: it names its `kty`. */
function isJsonWebKey(value: unknown): value is JsonWebKey {
  return isRecord(value) && typeof value.kty === 'string'
}

/**
 * The private JWK inside an envelope.
 *
 * @throws `ActorKeyDecryptionError` when it cannot be decrypted, `TypeError` when what it holds is
 * no JWK.
 */
function openPrivateJwk(envelope: EncryptedEnvelope, key: string | null): JsonWebKey {
  const jwk: unknown = JSON.parse(decryptText(envelope, key))
  if (!isJsonWebKey(jwk)) throw new TypeError('[fediverse] the decrypted actor key is not a JWK')
  return jwk
}

async function getStore(strapi: Core.Strapi): Promise<PluginStore> {
  return strapi.store({ type: 'plugin', name: 'fediverse' })
}

let warnedPlainKey = false

/** The raw `ENCRYPTION_KEY`, read the way Strapi's own encryption service reads it. */
export function configuredEncryptionKey(strapi: Core.Strapi): string | null {
  const value: unknown = strapi.config.get('admin.secrets.encryptionKey')
  return typeof value === 'string' && value !== '' ? value : null
}

/**
 * Encrypts the stored private keys still kept as plain JWK. `null` when there
 * is nothing to rewrite (already encrypted, or no `ENCRYPTION_KEY`).
 */
function sealPlainEntries(strapi: Core.Strapi, entries: StoredKeyPair[]): StoredKeyPair[] | null {
  const key = configuredEncryptionKey(strapi)
  if (entries.every((entry) => isEncryptedEnvelope(entry.privateJwk))) return null
  if (!key) {
    if (!warnedPlainKey) {
      warnedPlainKey = true
      strapi.log.warn(
        '[fediverse] ENCRYPTION_KEY is not set: the actor private key is stored unencrypted'
      )
    }
    return null
  }
  return entries.map((entry) =>
    isEncryptedEnvelope(entry.privateJwk)
      ? entry
      : { ...entry, privateJwk: encryptText(JSON.stringify(entry.privateJwk), key) }
  )
}

/** Seals the plain private keys of one store entry; whether it rewrote the entry. */
async function sealEntry(strapi: Core.Strapi, store: PluginStore, key: string): Promise<boolean> {
  const stored: unknown = await store.get({ key })
  if (!isStoredKeyPairs(stored)) return false
  const sealed = sealPlainEntries(strapi, stored)
  if (!sealed) return false
  await store.set({ key, value: sealed })
  return true
}

/**
 * Encrypts the stored actor key pairs that predate encryption at rest, so the database no longer
 * holds a plain private JWK: the entry of every site and the one kept from before the sites.
 * Run at boot.
 *
 * @remarks
 * Idempotent: an encrypted entry is never touched, so a wrong `ENCRYPTION_KEY`
 * cannot fail the boot here; it fails at first use instead. Without a key
 * (outside production) it only warns. The key material, and so the actor
 * identity, does not change.
 */
export async function encryptStoredActorKeys(strapi: Core.Strapi): Promise<void> {
  const store = await getStore(strapi)
  const found = await strapi.db.query(SITE_UID).findMany({ select: ['documentId'] })
  const sites = readAs(siteRefsSchema, found, 'the sites')
  const keys = [LEGACY_STORE_KEY, ...new Set(sites.map((row) => storeKey(row.documentId)))]
  let rewritten = 0
  for (const key of keys) {
    if (await sealEntry(strapi, store, key)) rewritten += 1
  }
  if (rewritten > 0) {
    strapi.log.info('[fediverse] encrypted the stored actor private key with ENCRYPTION_KEY')
  }
}

/**
 * Returns a site's actor key pairs (the default site's when `siteId` is omitted), generating and persisting them in the
 * plugin store on first use. Persisted as JWKs (WebCrypto export), so the
 * actor identity survives restarts — remote followers would otherwise break
 * on every deploy. Key ids are derived by Fedify from the current request
 * origin, which keeps them valid across dev/staging/prod domains.
 *
 * @remarks
 * The private JWK is stored encrypted with `ENCRYPTION_KEY`; a plain one is
 * encrypted on first use. A stored key is never replaced because it fails to
 * decrypt: that would change the actor identity for every follower.
 *
 * @throws `ActorKeyDecryptionError`, naming `ENCRYPTION_KEY`, when a stored
 * private key cannot be decrypted. The store is left as it was.
 */
export async function getActorKeyPairs(
  strapi: Core.Strapi,
  siteId?: string
): Promise<ActorKeyPairResult[]> {
  const site = await resolveSite(strapi, siteId)
  const store = await getStore(strapi)
  const stored: unknown = await store.get({ key: storeKey(site) })

  if (isStoredKeyPairs(stored)) {
    const key = configuredEncryptionKey(strapi)
    const pairs = await Promise.all(
      stored.map(async (entry) => ({
        publicKey: await importStoredJwk(entry.publicJwk, 'public'),
        privateKey: await importStoredJwk(
          isEncryptedEnvelope(entry.privateJwk)
            ? openPrivateJwk(entry.privateJwk, key)
            : entry.privateJwk,
          'private'
        ),
      }))
    )
    const sealed = sealPlainEntries(strapi, stored)
    if (sealed) await store.set({ key: storeKey(site), value: sealed })
    return pairs
  }

  // No persisted key pairs (first boot, or store wiped): generate one.
  const generated = await generateCryptoKeyPair(NEW_KEY_ALGORITHM)
  const privateJwk = await crypto.subtle.exportKey('jwk', generated.privateKey)
  const entry: StoredKeyPair = {
    name: 'main-key',
    publicJwk: await crypto.subtle.exportKey('jwk', generated.publicKey),
    privateJwk,
    algorithm: generated.publicKey.algorithm.name,
    generatedAt: new Date().toISOString(),
  }
  await store.set({ key: storeKey(site), value: sealPlainEntries(strapi, [entry]) ?? [entry] })
  strapi.log.info('[fediverse] generated and persisted a new actor key pair')

  return [
    {
      publicKey: await importStoredJwk(entry.publicJwk, 'public'),
      privateKey: await importStoredJwk(privateJwk, 'private'),
    },
  ]
}

/**
 * Whether the stored actor key can be used, reading the store only: it never generates a key pair
 * and never rewrites an entry, unlike `getActorKeyPairs`.
 *
 * @returns `missing` when no key pair is stored.
 * @throws `ActorKeyDecryptionError`, naming `ENCRYPTION_KEY`, when a private key cannot be decrypted.
 */
export async function verifyStoredActorKey(
  strapi: Core.Strapi,
  siteId?: string
): Promise<'ok' | 'missing'> {
  const store = await getStore(strapi)
  const stored: unknown = await store.get({ key: storeKey(await resolveSite(strapi, siteId)) })
  if (!isStoredKeyPairs(stored)) return 'missing'
  const key = configuredEncryptionKey(strapi)
  for (const entry of stored) {
    await importStoredJwk(entry.publicJwk, 'public')
    await importStoredJwk(
      isEncryptedEnvelope(entry.privateJwk)
        ? openPrivateJwk(entry.privateJwk, key)
        : entry.privateJwk,
      'private'
    )
  }
  return 'ok'
}

/**
 * Returns a site's persisted JWK entries as stored, private keys encrypted
 * (test/debug helper; also lets tests prove persistence without re-deriving keys).
 */
async function getStoredKeyPairEntries(
  strapi: Core.Strapi,
  siteId?: string
): Promise<StoredKeyPair[] | null> {
  const store = await getStore(strapi)
  const stored: unknown = await store.get({ key: storeKey(await resolveSite(strapi, siteId)) })
  return isStoredKeyPairs(stored) ? stored : null
}

export default (): {
  encryptStoredActorKeys: typeof encryptStoredActorKeys
  getActorKeyPairs: typeof getActorKeyPairs
  verifyStoredActorKey: typeof verifyStoredActorKey
  getStoredKeyPairEntries: typeof getStoredKeyPairEntries
} => ({
  encryptStoredActorKeys,
  getActorKeyPairs,
  verifyStoredActorKey,
  getStoredKeyPairEntries,
})
