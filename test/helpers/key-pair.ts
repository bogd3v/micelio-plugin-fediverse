import type { webcrypto } from 'node:crypto'
import { generateCryptoKeyPair } from '@fedify/fedify'

/** Fedify's `generateCryptoKeyPair`, typed with Node's `CryptoKeyPair` for the suites. */
export async function generateKeyPair(
  algorithm?: 'RSASSA-PKCS1-v1_5' | 'Ed25519'
): Promise<webcrypto.CryptoKeyPair> {
  return await generateCryptoKeyPair(algorithm)
}
