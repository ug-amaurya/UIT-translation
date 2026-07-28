# Translation App — How / What / Why

Based on `README.md`, `vercel.json`, and `dev-server.js`.

## What

A translation tool with three moving pieces:

- **Frontend** — an Angular app (`frontend/`) that takes text or JSON input and a target language.
- **Backend** — serverless functions under `api/` (`translate.js`, `health.js`), each wrapping `bing-translate-api` to do the actual translation.
- **Local dev server** — `dev-server.js`, a plain Express app that stands in for the Vercel functions while developing on `localhost`.

Deployment target is Vercel, config'd via `vercel.json`.

## How

**Production (Vercel):**
1. `vercel.json` sets `buildCommand: cd frontend && npm install && npm run build` and serves the compiled Angular app from `frontend/dist/frontend/browser`.
2. Requests to `/api/translate` and `/api/health` are routed (per the `routes` array) to their respective serverless functions, each with CORS headers attached at the routing layer and its own `maxDuration` (120s for translate, 5s for health — translation calls an external API and needs headroom; health is a cheap liveness check).
3. Everything else falls through `"handle": "filesystem"` then a catch-all rewrite to `/index.html`, so Angular's client-side router owns any non-API path.
4. `env.NODE_ENV` is pinned to `"production"` for the deployed functions.

**Local development:**
1. `npm run dev:api` runs `node dev-server.js` — a real Express server on port 3001 that re-implements the same `/api/translate` and `/api/health` routes by hand (not by importing `api/translate.js`), because Vercel's function runtime isn't available locally.
2. It loads `bing-translate-api` with a two-step fallback (`api/node_modules/...` first, then root `node_modules/...`) so it works whether the dependency was installed inside `api/` (matching how Vercel bundles it) or at the repo root.
3. Translation logic: `translateText` handles single strings; `translateObjectDeep` walks nested JSON recursively, translating only fields that pass `shouldTranslateField` (skips known technical keys like `id`, `mapping`, `value`, and skips short token-like strings such as IDs/codes); `translateBulkCodeList` handles a special mode that translates only object keys and leaves values untouched.
4. The route also accepts either `text` or `object` in the request body, and even sniffs whether a plain `text` payload is actually stringified JSON, transparently switching to object-mode translation — this mirrors the object/bulk-code-list options the real `api/translate.js` presumably exposes, so the frontend can be developed against `localhost:3001` and behave the same in prod.
5. Root `package.json` wires this up: `dev` runs `vercel dev` (simulates the full Vercel routing/functions), while `dev:full` runs frontend + `dev-server.js` concurrently for a faster inner loop.

## Why

- **Two different servers for the same routes** (`api/translate.js` for Vercel, `dev-server.js` for local) exists because Vercel serverless functions can't be `require`d and run directly with plain `node` — `dev-server.js` reimplements the contract in Express so local development doesn't depend on `vercel dev` (which is slower and needs Vercel CLI auth/project linking).
- **The fallback `require` in `loadTranslateModule`** exists because `bing-translate-api` may be installed in either `api/node_modules` (how Vercel packages a function's dependencies) or the project root, depending on which `npm install` step ran — the fallback keeps `dev-server.js` working regardless of install order.
- **`shouldTranslateField`'s skip-list and pattern check** exist to avoid corrupting structured data: translating an `id`, enum `value`, or short code (e.g. `"mr"`, `"field_1"`) would silently break app logic that depends on those exact strings, whereas free-text labels/descriptions are safe and useful to translate.
- **`maxDuration: 120` on `api/translate.js`** is generous because deep-object translation makes one external API call per translatable string — a form with many fields can take a while; `health.js` needs none of that, hence its tight 5s cap.
- **CORS headers are set both in `vercel.json` routing and again inside the Express handlers** — the `vercel.json` headers apply to the deployed routing layer, while `dev-server.js` needs its own CORS middleware (`cors()`) plus manual headers since it isn't going through Vercel's router at all locally.
- **The catch-all rewrite to `/index.html`** exists so client-side Angular routing works on refresh/deep-link — without it, a direct GET to a non-API Angular route would 404 at the Vercel edge instead of loading the SPA shell.
