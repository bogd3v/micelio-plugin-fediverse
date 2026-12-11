import type { Core } from '@strapi/strapi'
import { z } from 'zod'

import { DEFAULT_OBJECT_TYPE } from '../constants/object-type'
import { SITE_UID } from '../constants/uids'
import type { FederatedObjectType } from '../types/articles'
import { resolveSite } from './sites'
import { readAs } from '../utils/shape'

/** The setting itself is read as `unknown`: anything but `article` is the default. */
const settingsSchema = z
  .object({ fediverse: z.object({ objectType: z.unknown().optional() }).nullish() })
  .nullish()

/**
 * The type articles are sent as: `fediverse.objectType` of the site, read on every call so a
 * change needs no restart. Falls back to the `Note` default when the setting is empty, unknown or
 * cannot be read, so a site that never chose sends `Note` (#305).
 *
 * @param site - The site's `documentId`; the default site when omitted.
 */
export async function getObjectType(
  strapi: Core.Strapi,
  site?: string
): Promise<FederatedObjectType> {
  try {
    const found: unknown = await strapi.documents(SITE_UID).findOne({
      documentId: await resolveSite(strapi, site),
      populate: { fediverse: true },
    })
    const settings = readAs(settingsSchema, found, 'the object type of a site')
    return settings?.fediverse?.objectType === 'article' ? 'article' : DEFAULT_OBJECT_TYPE
  } catch (error) {
    strapi.log.warn('[fediverse] failed to load the object type from the site', {
      error,
    })
    return DEFAULT_OBJECT_TYPE
  }
}
