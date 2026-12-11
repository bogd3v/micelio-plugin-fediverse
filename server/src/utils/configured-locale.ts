import type { Core } from '@strapi/strapi'
import { z } from 'zod'

import { readAs } from './shape'

/** The i18n plugin's `locales` service, as far as the plugin calls it: what it answers is checked. */
interface LocalesService {
  find(): Promise<unknown>
  getDefaultLocale(): Promise<unknown>
}

const localesSchema = z.array(z.object({ code: z.string() }))

/**
 * Whether `code` is one of the locales configured in the i18n plugin, so an
 * unknown or oversized `locale` is rejected before it reaches a query.
 */
export async function isConfiguredLocale(strapi: Core.Strapi, code: string): Promise<boolean> {
  const locales = readAs(localesSchema, await localesOf(strapi).find(), 'the locales')
  return locales.some((locale) => locale.code === code)
}

/** The locale an article must have published to be federated: its anchor. */
export async function getDefaultLocale(strapi: Core.Strapi): Promise<string> {
  const locale = await localesOf(strapi).getDefaultLocale()
  return readAs(z.string(), locale, 'the default locale')
}

function localesOf(strapi: Core.Strapi): LocalesService {
  return strapi.plugin('i18n').service('locales')
}
