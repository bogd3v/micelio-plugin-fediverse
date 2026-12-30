# Release notes and upgrade notes: 0.8.0 and 0.8.1

**Kind:** how-to. The release notes of `@micelio/strapi-plugin-fediverse` `0.8.0`, a breaking change before 1.0.0 (standard, section 7), and of the patch `0.8.1` (last section). The Release workflow takes the Compatibility bullets, the Breaking changes and the Upgrade notes below as its `compatibility`, `breaking_changes` and `upgrade_notes` inputs; for `0.8.1` it takes the Compatibility bullets, no breaking changes, and the section `0.8.1` as the upgrade notes. The notes of `0.7.0` to `0.7.3` are in [upgrade-0.7.md](upgrade-0.7.md).

## Compatibility

- Declares the Micelio release line `0.11` (`"micelio": "0.11"` in `package.json`), the line of the core `0.7.0` that `0.8.0` was built for. `0.8.1` keeps the line `0.11` and also supports the core `0.8.0`, of line `0.12`.
- Tested with `@micelio/strapi-plugin-core` `0.8.0` (the suites' pinned devDependency) and `0.7.0`, `0.6.2`, `0.5.0`, `0.4.0` and `0.2.0` (once by hand each), Strapi `5.59.0` and `strapi-plugin-comments` `3.2.4`. The peer range is `^0.2.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (0.8.1; 0.8.0 declared `^0.2.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0` and 0.7.3 declared `^0.2.0 || ^0.4.0 || ^0.5.0 || ^0.6.0`): a host on the core `0.2.0`, `0.4.0`, `0.5.0`, `0.6.x` or `0.7.0` keeps working, and a host on the core `0.8.0` can install this package. On `0.x` a caret admits only one minor, so `0.3.z` is not in the range.
- Node `>=22.19.0`.
- PostgreSQL `14` or later, the minimum Strapi 5 documents for its PostgreSQL support, for the durable delivery queue (the two PostgreSQL suites run on PostgreSQL `18`, in CI and for this release). SQLite works without the durable queue: deliveries then wait in memory and a restart loses them ([configure.md](https://github.com/bogd3v/micelio-plugin-fediverse/blob/v0.8.0/docs/operate/configure.md#delivery-queue-and-database-connections)).

## Breaking changes

- **A value of an unexpected shape is refused.** Where the plugin reads a row, a setting or a service answer from Strapi, the database or another plugin, a value without the shape its source promises now throws, where `0.7.3` read it wrongly or went on. In most cases the error is `[fediverse] unexpected shape of <source>: <fields>` ([logging.md](https://github.com/bogd3v/micelio-plugin-fediverse/blob/v0.8.0/docs/security/logging.md)); the boot step that fills the default site throws a `ZodError` that names only the fields, and the refusals of the admin permission service and the component registry name the source and no fields. When the value is read at boot (a site row, the plugin's rows that have no site, the admin permission service, the component registry), the error stops the boot, on any database. A host with standard Strapi, the core and `strapi-plugin-comments` in the tested versions is not affected. A host that overrides those services or writes the plugin's rows by hand can see the error, and fixes the value it names.
- **On PostgreSQL, a `database.connection.connection` that is not an object stops the boot**, with an error that names `database.connection`. A host whose `config/database.ts` gives that key as a function (which Knex accepts) sets it as an object (`connectionString`, or the host, port, user, password and database fields) before upgrading. SQLite is not affected.

## What changes

- **The peer range** of `@micelio/strapi-plugin-core` admits the core `0.7.0` (above).
- **Neither of the two `!` changes of the core 0.7.0 reaches this package.** The `gallery` block replaces the `slider` block: the plugin uses nothing of the block catalogue. A save of a site that changes its theme now needs the themes permission when it is made in a request: the plugin's writes of a site (the 0.7 boot step, and the actor identifier of a new site) send no theme, so they change none. The `afterPublish` and `afterUnpublish` handlers receive the same payload and still federate (`test/fediverse-editorial-hooks.test.ts`). Upgrade the core by its own release notes.
- **Refactors made since 0.7.3.** `server/src/federation.ts` is split into modules by job, the sources pass the compiler options of `@micelio/tsconfig` 0.2.0 and the typed rules of `@micelio/eslint-config` 0.3.0, and comparisons use strict equality. Besides the refusals above and the telemetry attribute in the Upgrade notes, they change no behaviour, route, log line, variable or UID.
- **New runtime dependency:** `zod` `^4.6.7`, which does the checks of the first breaking change. npm installs it with the package.

## Upgrade notes

> **Fediverse 0.8.0.** Take a database backup first. On PostgreSQL, check `config/database.ts`: `database.connection.connection` has to be an object, not a function (Breaking changes above). A host that overrides the services the plugin reads, or writes its rows by hand, tries the upgrade on a copy of the database first: a value of an unexpected shape stops the boot with the error that names it. There is nothing else to do: no migration, no variable, no route and no UID changes.
>
> On PostgreSQL the Fedify telemetry attribute `fedify.queue.native_retrial` is now `false` where it was not set. Only a host that collects Fedify's telemetry sees it.
>
> Upgrade the core by its own release notes: this package does not need any step of them.

## 0.8.1

A patch. The wider peer range changes no behaviour, route, log line, variable or UID, and there is nothing to do for this package.

- The peer range of `@micelio/strapi-plugin-core` is now `^0.2.0 || ^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`: a host on the core `0.2.0`, `0.4.0`, `0.5.0`, `0.6.x` or `0.7.0` keeps working, and a host on the core `0.8.0` can install this package. On `0.x` a caret admits only one minor, so `0.3.z` is not in the range.
- Tested with `@micelio/strapi-plugin-core` `0.8.0` (the suites' devDependency, pinned) and, once by hand each, `0.7.0`, `0.6.2`, `0.5.0`, `0.4.0` and `0.2.0`; Strapi `5.59.0` and `strapi-plugin-comments` `3.2.4` as before. The declared Micelio release line stays `0.11`, although the core `0.8.0` declares `0.12`.
- The core's four `!` changes of 0.8.0 (`feature-grid`, `quote`, `pricing` and the check of the SVG images of badges) are in the block catalogue, which the plugin does not use. Its `afterPublish` and `afterUnpublish` handlers still federate (`test/fediverse-editorial-hooks.test.ts`).
- The core `0.8.0` also refuses malformed stored rows. With this plugin enabled, a site with no `documentId` stops the boot, as it already did with this package `0.8.0`; a site with no `documentId` or `slug` makes the routes that read the site of the request answer 500, the public stats routes of this plugin among them. A site saved through Strapi has both.
- The core `0.8.0` is a breaking release with steps of its own: upgrade it by its own release notes. A site on `micelio-cms` takes it with `micelio-cms` `0.12.0`, not alone.
