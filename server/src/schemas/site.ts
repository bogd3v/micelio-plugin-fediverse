import { z } from 'zod'

/** The `fediverse-actor` section of a site, as a query populates it. */
export const actorSectionSchema = z.object({ identifier: z.string().nullish() }).nullish()
