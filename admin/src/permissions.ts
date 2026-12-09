/** The admin permissions the components check, registered on the server (`constants/permissions.ts`). */

/** Blocks and unblocks followers and retries failed deliveries. */
export const MANAGE_PERMISSION = { action: 'plugin::fediverse.manage', subject: null } as const
