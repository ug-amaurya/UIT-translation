# CLAUDE.md

Guidance for Claude Code when working in this repo.

## What this is

`UIT-translation` — a small standalone translation utility (Angular + Express-style serverless
functions on Vercel, wrapping `bing-translate-api` with a `@vitalets/google-translate-api`
fallback for the languages bing doesn't support). It is **not** one of the four UltraIntake
platform repos and has no relation to their DB/API/Lambda/UI stack — treat it as its own project.

```
UIT-translation/
├── frontend/        # Angular 21 app (standalone components, ng serve)
├── api/             # Vercel serverless functions: translate.js, health.js
├── dev-server.js    # Express server standing in for Vercel functions during local dev
├── vercel.json      # Vercel routing/build config
└── package.json     # root scripts (dev, build, deploy helpers)
```

Read `ARCHITECTURE_NOTES.md` before touching `api/translate.js` or `dev-server.js` — it explains
*why* the two servers duplicate the same route logic (Vercel functions can't be `require`d and run
directly with plain `node`), and the reasoning behind the caching/timeout/skip-field choices.
`DEPLOYMENT.md` covers production config (rate limiting, env vars, Vercel deploy steps).

## Key thing to know: dev-server.js duplicates api/translate.js

`dev-server.js` is a hand-written Express reimplementation of `api/translate.js` and
`api/health.js`, used for `npm run dev:api` / `npm run dev:full` since Vercel's function runtime
isn't available on localhost. **If you change request/response shape, validation, caching, or
field-skip logic in `api/translate.js`, mirror the change in `dev-server.js`** (and vice versa) —
nothing enforces they stay in sync. The skip-list regexes for "don't translate this string" (URLs,
emails, UUIDs, numbers, short ID-like tokens) are also duplicated a third time in
`frontend/src/app/translation.service.ts` (`shouldTranslateLeaf`) for the chunked client-side
translation path — keep all three in agreement.

## Two translation providers

`api/translate.js` and `dev-server.js` each have a `translateOne(text, targetLanguage)` helper
that routes to `@vitalets/google-translate-api` for a hardcoded `GOOGLE_ONLY_LANGUAGES` set (~49
codes — e.g. `qu`, `gd`, `hmn`, `ak`, `mni-mtei`) and falls through to `bing-translate-api`
(179 languages) for everything else. This exists because the org's language master list
(`webportal.language` / `users.language` in UltraIntake-Cloud-DB, from `language.constants.ts`,
~193 languages using Google's code scheme) includes languages bing-translate-api has no code for
at all — Google Translate covers all of them since the DB list was seeded from Google's own set.
**`GOOGLE_ONLY_LANGUAGES` is a fourth thing duplicated between `api/translate.js` and
`dev-server.js`** (on top of the skip-pattern regexes below) — keep both copies identical. All
callers of the real translation functions go through `translateOne`, not `translate()` directly;
if you add a new translation call site, route it through `translateOne` too.

## Key-based translate overrides

On top of the value-pattern skip check (`shouldTranslateField`/`shouldTranslateLeaf`), all three
files (`api/translate.js`, `dev-server.js`, `translation.service.ts`) now also check the object
*key* a value came from, checked before the value-pattern rule:

- `NEVER_TRANSLATE_KEYS` — skip the entire subtree (string, object, or array) untouched, regardless
  of what the value looks like: `dateFormatAdvanceCondition`, `advanceCondition`,
  `advanceValidation`, `bulkCodeList`, `dependOnValue`, `codeList`, `autoPopulate`,
  `codelistAdvanceCondition`. (`dev-server.js` additionally skips `id`, `mapping`, `dependOnField`,
  `value`, `symbol`, `fileType`, `fileName`, `fileSize`, `subLabelFontStyle`,
  `subLabelHeadingColor` — a pre-existing gap where `api/translate.js` doesn't skip those yet.)
- `ALWAYS_TRANSLATE_KEYS` — force-translate even if the value looks like a short bare token the
  pattern check would otherwise skip (e.g. `"Add"`, `"Next"`): `addButtonLabel`,
  `removeButtonLabel`, `previousButtonLabel`, `nextButtonLabel`.

This is a **fifth thing** duplicated across the three files (joining the value-pattern regexes and
`GOOGLE_ONLY_LANGUAGES`) — keep all three sets identical when adding/removing a key.

## Commands

Run from repo root unless noted.

```bash
npm run install:all        # installs root + frontend/ + api/ deps
npm run dev                 # vercel dev — full Vercel routing simulation (slower, needs vercel CLI)
npm run dev:full            # ng serve (proxied to :3001) + dev-server.js — faster inner loop
npm run dev:frontend        # cd frontend && npm start (ng serve --proxy-config proxy.conf.json)
npm run dev:api             # node dev-server.js  (Express, port 3001)
npm run build                # cd frontend && npm install && npm run build
npm run lint                 # cd frontend && npm run lint
```

Frontend-only, from `frontend/`:

```bash
npm start        # ng serve --proxy-config proxy.conf.json (proxies /api/* to localhost:3001)
npm test          # ng test (uses vitest, not Karma)
npm run build
```

`frontend/proxy.conf.json` routes `/api/*` to `http://localhost:3001` — so `dev-server.js` must be
running (via `npm run dev:api` or `npm run dev:full`) for the Angular dev server to reach the API.

## Frontend conventions

- Angular 21, standalone components (no NgModules) — `frontend/src/app/app.ts`,
  `app.config.ts`, `app.routes.ts`.
- `translation.service.ts` is the single API client: `translateText` (single string),
  `translateComplexObject` (whole-object POST), `translateObjectChunked` (flattens large objects
  into leaf strings, batches them via `translateStringsBulk` to avoid serverless timeouts on big
  forms — prefer this path for large/nested payloads).
- Test runner is **vitest**, not Karma/Jasmine — different from the UltraIntake-Cloud-UI Nx repo.

## API conventions (`api/translate.js`, mirrored in `dev-server.js`)

- `POST /api/translate` accepts exactly one of `text`, `object`, or `strings` in the body, plus
  `targetLanguage`. `strings` (bulk mode, max 200 per call) is what the frontend's chunked path
  uses; `object` deep-translates nested JSON in place.
- In-memory (per-instance) rate limiting, response caching (1h TTL), and metrics — none of this
  persists across serverless cold starts or multiple instances; don't assume it's durable.
- Don't remove the skip-pattern checks (`shouldTranslateField` / `shouldTranslateLeaf`) without
  updating all three copies — they exist to stop IDs, enum values, URLs, emails, and UUIDs from
  being mistranslated and silently breaking whatever consumes the translated JSON.

## General

- No test suite exists for `api/` (`npm test` there is a stub). Don't add `.spec.ts`/test files
  unless explicitly asked — same rule as the rest of this workspace.
- Config (rate limits, cache TTL, CORS origin, timeouts) is env-var driven per `DEPLOYMENT.md` —
  don't hardcode values that already have an `API_*`/`CORS_*`/`CACHE_*` env var.
- Deploy is Vercel-only (`vercel --prod`); there is no Docker/ECR path here unlike the UltraIntake
  platform repos.
