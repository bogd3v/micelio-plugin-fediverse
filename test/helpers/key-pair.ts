import type { webcrypto } from 'node:crypto'
import { generateCryptoKeyPair } from '@fedify/fedify'

/**
 * Fedify's `generateCryptoKeyPair`, typed with Node's `CryptoKeyPair`: Fedify's declarations name
 * the DOM global, which this project does not load, so its result is `any`.
 */
export async function generateKeyPair(
  algorithm?: 'RSASSA-PKCS1-v1_5' | 'Ed25519'
): Promise<webcrypto.CryptoKeyPair> {
  return (await generateCryptoKeyPair(algorithm)) as webcrypto.CryptoKeyPair
}
