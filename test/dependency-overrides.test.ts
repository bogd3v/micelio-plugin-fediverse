import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

// The `vite` entry of `overrides` in package.json (docs/architecture/federation.md, "Dependency
// overrides"): it lifts the `vite` that packages of the lockfile pin out of the range of
// GHSA-p4f5-76q4-ffq7, and goes when none of them pins a vulnerable one. Both tests read only the
// two files.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** The first release of the 6.4 line that GHSA-p4f5-76q4-ffq7 does not cover. */
const FIXED_VITE = '6.4.6'

const VITE_PATH = /(^|\/)node_modules\/vite$/

/** An exact version, not a range (`^6.4.5`, `^4 || ^5`). */
const EXACT_VERSION = /^\d+\.\d+\.\d+$/

const manifestSchema = z.object({ overrides: z.record(z.string(), z.unknown()).optional() })

const lockfileSchema = z.object({
  packages: z.record(
    z.string(),
    z.object({
      version: z.string().optional(),
      dependencies: z.record(z.string(), z.string()).optional(),
    })
  ),
})

const manifest = manifestSchema.parse(readJson('package.json'))
const lockfile = lockfileSchema.parse(readJson('package-lock.json'))

describe('dependency overrides', () => {
  it('resolves no vite below 6.4.6', () => {
    const resolved = Object.entries(lockfile.packages).filter(([key]) => VITE_PATH.test(key))
    expect(resolved.length).toBeGreaterThan(0)
    const below = resolved
      .filter(([, entry]) => isBelow(entry.version ?? '', FIXED_VITE))
      .map(([key, entry]) => `${key}@${entry.version ?? ''}`)
    expect(below).toEqual([])
  })

  it('keeps the vite override only while a package pins a vite below 6.4.6', () => {
    const pins = Object.entries(lockfile.packages).flatMap(([key, entry]) => {
      const declared = entry.dependencies?.vite
      if (declared === undefined || !EXACT_VERSION.test(declared)) return []
      return isBelow(declared, FIXED_VITE) ? [`${key} pins ${declared}`] : []
    })
    // `pins` is on both sides so that a failure lists the packages.
    expect({ pins, override: manifest.overrides?.vite !== undefined }).toEqual({
      pins,
      override: pins.length > 0,
    })
  })
})

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(`${ROOT}${file}`, 'utf8'))
}

/** Whether the `x.y.z` of `version` is below `target`. A version with no `x.y.z` counts as below. */
function isBelow(version: string, target: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number)
  if (parts === undefined) return true
  const other = target.split('.').map(Number)
  for (const [i, part] of parts.entries()) {
    const wanted = other[i] ?? 0
    if (part !== wanted) return part < wanted
  }
  return false
}
