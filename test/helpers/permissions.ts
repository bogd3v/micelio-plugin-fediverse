/** The users-permissions role of a type (`public`, `authenticated`). */
async function getRole(type: string): Promise<{ id: number }> {
  return strapi.query('plugin::users-permissions.role').findOne({ where: { type } }) as Promise<{
    id: number
  }>
}

/** The role of a visitor with no account. */
async function getPublicRole() {
  return getRole('public')
}

export { getPublicRole }
