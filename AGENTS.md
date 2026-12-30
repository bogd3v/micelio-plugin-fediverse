# AGENTS.md

Instructions for coding agents working in this repository. Micelio's fediverse federation (ActivityPub) as a Strapi 5 plugin.

## Engineering standard

The rules shared by every Micelio repository live in [`docs/engineering-standard.md`](docs/engineering-standard.md). This repository follows standard version 2.5 (`standard: 2.5`; `npm run lint:standard` checks the copy against the hashes bundled in `@micelio/eslint-config`). This file adds what is specific to this repository and never relaxes the standard. The copy is kept in step by the Micelio bot's `docs(standard): sync to X.Y` pull requests: review and merge them, do not edit the file by hand.

## Commands

```bash
npm ci
npm run check            # typecheck, lint, format:check, test:coverage, lint:licenses, lint:standard and lint:unused
npm run build            # bundles server/src and admin/src to dist/ (esbuild, scripts/build.mjs)
npm run dev              # the same, rebuilding on change
npm test                 # builds, then runs the suites; one suite: npx vitest run test/fediverse.test.ts
npm run test:coverage    # the same suites with v8 coverage; fails below the floor in vitest.config.mts
npm run lint:unused      # knip: fails on an export or exported type that nothing imports (knip.json)
```

Two suites run only with a PostgreSQL server: `TEST_DATABASE_URL=postgres://user:pass@127.0.0.1:5432/postgres npm test` (the queue tests, `test/fediverse-queue-postgres.test.ts` and `test/fediverse-delivery-restart.test.ts`).

The `test` and `test:coverage` scripts set `UV_THREADPOOL_SIZE=64`: Vitest runs one worker per core in one process, they share libuv's 4-thread pool, and the Strapi boots of the suite compete for it until deliveries time out. The variable must be in the process environment (the script); set in `vitest.config.mts` it is too late. A single suite run with `npx vitest run` does not need it.

## Structure

- `server/src/` — the plugin's server (entry `index.ts`; `federation.ts` and `federation/`, `constants/`, `types/`, `schemas/`, `services/`, `controllers/`, `routes/`, `utils/`, `content-types/`). It is its own TypeScript project (`server/tsconfig.json`) bundled by esbuild into `dist/strapi-server.js`, the package's `./strapi-server` export. The host lists the plugin as always enabled: it reads `FEDIVERSE_ENABLED` itself. It never imports from a host's `src/`.
- `admin/src/` — the admin panel and page (`admin/tsconfig.json`). The admin entry (`index.ts`: the Fediverse page and the article panel) is bundled into `dist/strapi-admin.mjs` and `.js`, the package's `./strapi-admin` export.
- `docs/` — the documents, filed by reader: `architecture/federation.md` (how the plugin works, for contributors; the findings behind each decision), `api.md` (the public routes), `operate/configure.md` (the operator: what the host provides, every variable, enabling, the delivery queue) and `operate/upgrade-0.7.md` (the upgrade notes of 0.7), `operate/upgrade-0.8.md` (the release notes of 0.8) and `security/` (`logging.md`, the `[fediverse]` log lines and the security event; `keys.md`, the actor key and its algorithms; `data.md`, the data the plugin holds and its levels), plus the shared standard (`engineering-standard.md`, `standard/`).
- `.claude/skills/strapi-fediverse/` — the skill for federation work, with the `fediverse` agent (`.claude/agents/fediverse.md`).
- `test/` — the suites (`fediverse-*.test.ts`, `package.test.ts`, `licenses-script.test.ts`, `dependency-overrides.test.ts`), `strapi.ts` (boots the clean Strapi) and `helpers/`. `test/app/` is that clean Strapi 5 on SQLite: the plugin, `@micelio/strapi-plugin-core`, `strapi-plugin-comments` and users-permissions, with the content types and middlewares a host provides (see the README). `test/app/types/generated/` is written by `strapi ts:generate-types` (run it in `test/app` with `FEDIVERSE_ENABLED=true` and `FEDIVERSE_ACTOR_IDENTIFIER` set) when a content type of the app changes.
- `scripts/` — `build.mjs` (`npm run build`), `check-licenses.mjs` (`npm run lint:licenses`) and `release/version.mjs` (the release plan, read by the Release workflow).
- `.github/workflows/` — `ci.yml`, `issue-ready.yml`, `release.yml` and `pr-labels.yml`; CI calls the reusable workflows of `micelio-engineering`, and `ci.yml` also has the job `postgres-suites`, which runs the two PostgreSQL suites on a service container.

## Rules

- Before changing federation code, read `docs/architecture/federation.md` and the skill `strapi-fediverse`. A change to behaviour, a variable, a route, a log line or a key changes the document of its reader (`docs/api.md`, `docs/operate/configure.md`, `docs/security/`) in the same pull request. The plugin's name is `fediverse`, so the UIDs `plugin::fediverse.*` and the actions `plugin::fediverse.read` and `.manage` never change (standard, section 6).
- Dependencies are pinned as in `micelio-cms`: Fedify's packages and `postgres` exactly. The suites run on Strapi `5.59.0` and `strapi-plugin-comments` `3.2.4`, the versions the moved suites passed on.
- Types and constants: `server/src/types/<domain>.ts` and `server/src/constants/<domain>.ts` are the shared folders of the server (standard, TypeScript profile, section 4). A Zod schema that more than one file needs, or that a shared type is inferred from, is in `server/src/schemas/<domain>.ts`.
- A value from Strapi, a request, the store or a remote server is checked, not asserted: `readAs` of `server/src/utils/shape.ts` with a Zod schema, or `hasMethod` and `isRecord` for a service that has no type.
- Hard limits: `.claude/TEAM.md`. Never push, merge, tag, release or deploy without the human's approval, and never read secrets.
- Work moves through the gates of the Micelio factory ([`docs/factory.md`](https://github.com/bogd3v/micelio-engineering/blob/main/docs/factory.md) in `micelio-engineering`): planner, master, worker, blind reviewer, verifier, then the maintainer. This repository has no stack (no `Dockerfile`, no compose file): in a `full` issue the worker proves each acceptance criterion, and the verifier re-runs the draft, with the commands of `## Commands` (`npm run check`, and `npm test` with `TEST_DATABASE_URL` for the two PostgreSQL suites) on a clean copy of the worktree. An `express` or `normal` issue does not run those steps ([Lanes](https://github.com/bogd3v/micelio-engineering/blob/main/docs/factory.md#lanes) of `docs/factory.md`; `## Lanes` below sets the lane of a path). When `npm run check` runs in a container (the `node:22` image, `.nvmrc`), pass the worker limit into it (`-e VITEST_MAX_WORKERS=2`, or the value `factory-slot.sh run` sets): with every core taken, the Strapi boots of the suites time out.
- Before 1.0.0 a breaking change raises `y` and everything else raises `z` (section 7). The bump is made by a `chore(release)` pull request before the tag.

## Lanes

The globs `factory-tools lint-lane` reads to set an issue's lane (`docs/factory.md` of `micelio-engineering`, "Lanes"). A path that matches `stack:` or `contract:` is `full`; one that matches only `express:` is `express`, unless it is normative (`AGENTS.md`, `CLAUDE.md`, `.claude/`, the standard); every other path is `normal`. `stack:` is what the stack runs on: this repository has no stack, so it holds the Node version and the script that resolves the images CI runs in (which does not exist yet). `contract:` is where a contract of section 6 of the standard lives here: the content types, the routes and their response shapes, the URI paths and UIDs, the permissions, the extension and site-export sections the plugin registers with the core, the boot migrations and the stored actor-key envelope, the operator interface (the variables, the files that read them, `.env.example`, the operator documentation in `docs/operate/`, the public routes in `docs/api.md`) and what the published package exports (`package.json`). `express:` is Markdown that instructs no agent and records no decision.

```text
stack: .nvmrc, scripts/ci/
contract: package.json, .env.example, server/src/content-types/, server/src/routes/, server/src/controllers/, server/src/constants/paths.ts, server/src/constants/uids.ts, server/src/constants/permissions.ts, server/src/constants/extensions.ts, server/src/constants/site-actor.ts, server/src/services/permissions.ts, server/src/services/export-section.ts, server/src/services/site-section.ts, server/src/constants/actor.ts, server/src/utils/federation-enabled.ts, server/src/utils/public-origin.ts, server/src/utils/frontend-url.ts, server/src/utils/removed-variables.ts, server/src/services/articles.ts, server/src/services/cut-over.ts, server/src/services/default-site.ts, server/src/services/federated-articles.ts, server/src/utils/key-encryption.ts, admin/src/permissions.ts, docs/api.md, docs/operate/
express: README.md, CONTRIBUTING.md, THIRD-PARTY.md, docs/architecture/, docs/security/
```
