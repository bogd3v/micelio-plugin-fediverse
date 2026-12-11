/**
 * The services of the running Strapi that the suites call. Strapi types a service as `any`; these
 * name the methods a test relies on, nothing more.
 */
import type followers from '../../server/src/services/followers'
import type interactions from '../../server/src/services/interactions'
import type lifecycle from '../../server/src/services/lifecycle'

interface FediverseServices {
  followers: ReturnType<typeof followers>
  interactions: ReturnType<typeof interactions>
  // Not from its source, which names DOM globals (`CryptoKey`) that this project does not load.
  keys: {
    getActorKeyPairs(strapi: object): Promise<unknown[]>
    getStoredKeyPairEntries(strapi: object): Promise<unknown[] | null>
  }
  lifecycle: ReturnType<typeof lifecycle>
}

interface Entity {
  id: number
}

/** A service of this plugin, typed from its source. */
export function fediverseService<Name extends keyof FediverseServices>(
  name: Name
): FediverseServices[Name] {
  return strapi.plugin('fediverse').service(name)
}

/** The admin's role service. */
export function adminRoles(): {
  getSuperAdmin(): Promise<Entity>
  create(data: { name: string; description: string }): Promise<Entity>
  assignPermissions(roleId: number, permissions: object[]): Promise<unknown>
} {
  return strapi.service('admin::role') as ReturnType<typeof adminRoles>
}

/** The admin's user service. */
export function adminUsers(): { create(data: object): Promise<Entity> } {
  return strapi.service('admin::user') as ReturnType<typeof adminUsers>
}

/** The token in the body of an answer of `POST /admin/login`. */
export function adminTokenOf(res: { body: unknown }): string {
  const { data } = res.body as { data: { token?: string; accessToken: string } }
  return data.token ?? data.accessToken
}

/** The ids of every admin permission action Strapi has registered. */
export function adminActionIds(): string[] {
  const permissions = strapi.service('admin::permission') as {
    actionProvider: { keys(): string[] }
  }
  return permissions.actionProvider.keys()
}

/** Makes users-permissions read its permissions again. */
export async function reloadUsersPermissions(): Promise<void> {
  const service = strapi.service('plugin::users-permissions.users-permissions') as {
    initialize(): Promise<void>
  }
  await service.initialize()
}

/** The i18n plugin's locales service. */
export function i18nLocales(): {
  find(): Promise<{ code: string }[]>
  findByCode(code: string): Promise<unknown>
  create(locale: { code: string; name: string }): Promise<unknown>
  getDefaultLocale(): Promise<string>
} {
  return strapi.plugin('i18n').service('locales')
}

/** The core's editorial hooks, as a suite fires them. */
export function coreHooks(): {
  runAfter(name: 'afterPublish' | 'afterUnpublish', payload: object): Promise<unknown>
} {
  return strapi.plugin('micelio').service('hooks')
}
