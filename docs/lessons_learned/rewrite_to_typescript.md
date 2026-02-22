# FrontBrowser v3 — TypeScript Rewrite

## Overview

Migrated ~5000 lines of vanilla Node.js (.mjs) to TypeScript across 15 service modules, added centralized config, structured logging, route extraction, code dedup, and 56 unit tests.

## What Changed

### Phase 1: TypeScript Foundation

- **Runtime**: `tsx` (no build step, direct TS execution with hot reload via `tsx watch`)
- **Testing**: `vitest` (56 tests, ~1s runtime)
- **Module resolution**: Node16 — imports use `.js` extensions in TypeScript source
- **Strict mode**: `tsconfig.json` with `strict: true`, `noEmit: true`
- **Shared types**: `services/types.ts` — 15+ interfaces (`TenantSlot`, `BrowserHandle`, `SessionEntry`, `KeyResolution`, `HealthInfo`, `RouteContext`, etc.)

All JSDoc `@typedef`/`@param`/`@returns` replaced with inline TypeScript annotations. Untyped `Map`s replaced with typed generics (e.g., `Map<string, TenantSlot>`). `any` used sparingly for CDP protocol messages, Defuddle results, and Playwright internals.

### Phase 2: Centralized Config (`services/config.ts`)

Single frozen `config` object replacing ~20 scattered `process.env` reads across 9 files:

```typescript
export const config: Config = Object.freeze({
  apiPort, apiUrl, adminKey,
  tenantTtlMinutes, sessionTtlMinutes, persistTtlDays,
  screenWidth, screenHeight, vpnApiPort,
  dbPath, tenantDataBase,
  baseDisplay, baseVncPort, baseCdpPort,
  vpnSettleDelayMs, browserRestartDelayMs, maxBodySize,
  timezone, openaiApiKey, aiModel,
  rateLimits: { admin, run, vpnSwitch, aiGenerate },
});
```

Only legitimate `process.env` remaining: `{ ...process.env, DISPLAY }` for subprocess env inheritance in `tenantBrowser.ts` and `browserLauncher.ts`.

### Phase 3: Structured Logger (`services/logger.ts`)

Factory function `createLogger(prefix)` with level filtering (`LOG_LEVEL` env var):

```typescript
const log = createLogger('Tenant');
log.info('Created tenant');  // → [Tenant] Created tenant
```

Replaced all `console.log('[Tag] ...')` calls. Levels: `debug`, `info`, `warn`, `error`.

### Phase 4: Route Extraction

`cdpProxy.ts` reduced from **830 → 374 lines**. Route handlers extracted to `routes/`:

| File | Endpoints |
|------|-----------|
| `routes/helpers.ts` | `readBody`, `applyRateLimit`, `resolveApiKey`, `validateAdminKey`, `getSessionId`, `getVpnConfig` |
| `routes/admin.ts` | `/admin/keys`, `/admin/tenants/:id`, `/admin/vpn/*` |
| `routes/vpn.ts` | `/vpn/configs`, `/vpn/slots`, `/vpn/status`, `/vpn/switch` |
| `routes/sessions.ts` | `/sessions`, `/sessions/:id`, `/sessions/:id/focus` |
| `routes/scripts.ts` | `/run`, `/demos`, `/ai/generate` |
| `routes/content.ts` | `/get/content`, `/screenshot` |
| `routes/cdp.ts` | `/json/*`, `/cdp` |

`cdpProxy.ts` retains: server lifecycle, CORS/security headers, auth dispatch, WebSocket upgrade handler, VNC bridge, and inline VNC HTML page.

### Phase 5: Code Dedup (`tenantBrowser.ts`)

Extracted `launchSlotBrowser(slot, opts)` helper replacing 4 duplicated launch+crash-restart patterns across `createTenant`, `restartBrowser`, `restartBrowserForVpnChange`, and `evictOldestVpn`.

### Phase 6: Minor Fixes

- **`rateLimiter.ts`**: Added `pruneStaleKeys(maxIdleMs)` to clean up idle rate limit entries
- **`cdpProxy.ts`**: Fixed `activeConnections` drift with `decremented` boolean flag (prevents double-decrement on close+error)

## Docker Setup

### Problem

The bind mount `./browser:/home/user/browser` overwrites the Dockerfile's `COPY server` + `npm install`. The host-compiled `better-sqlite3` native module has wrong glibc for the container (Node 18 slim = Debian bookworm).

### Solution

1. **`Dockerfile`**: Pre-installs deps into `/opt/server-deps/` as an image cache layer. Does NOT copy source code (bind mount handles that).
2. **`docker-compose.yml`**: Named volume `server-node-modules` for `/home/user/browser/server/node_modules` — isolates container's native modules from host.
3. **`startup.sh`**: Seeds `node_modules` from image cache on first run (`cp -a /opt/server-deps/node_modules/. node_modules/`), then runs `npm install --prefer-offline` to sync.

Live reloading: `tsx watch` picks up source file changes instantly via the bind mount.

## Tests

7 test files, 56 tests, all pure/unit (no browser or network required):

| File | Tests | What's covered |
|------|-------|----------------|
| `rateLimiter.test.ts` | 6 | Sliding window, blocking, expiry, pruning |
| `scriptRunner.test.ts` | 6 | `validateCode` — blocks import/process/require/global |
| `browserLauncher.test.ts` | 6 | `getBrowserArgs` — CDP port, proxy, stealth flags |
| `contentExtractor.test.ts` | 18 | `cleanUrl`, `resolveMarkdownUrls`, `extractLinksFromHtml`, `htmlToMarkdown`, `simplifyHtmlString` |
| `keyStore.test.ts` | 8 | CRUD with `:memory:` SQLite — create, resolve, list, revoke, delete |
| `sessionStore.test.ts` | 8 | Session state + VPN pref persistence with `:memory:` SQLite |
| `logger.test.ts` | 4 | Prefix tagging, level routing, multi-arg |

Run: `npm test` (or `npx vitest run`)
Type check: `npm run typecheck` (or `npx tsc --noEmit`)

## File Structure (after rewrite)

```
browser/server/
├── index.ts                    # Entry point
├── tsconfig.json               # TypeScript config
├── package.json                # tsx + vitest + types
├── services/
│   ├── types.ts                # Shared interfaces
│   ├── config.ts               # Centralized env/constants
│   ├── logger.ts               # Structured logger factory
│   ├── tenantBrowser.ts        # Per-tenant browser lifecycle
│   ├── browserLauncher.ts      # Brave launch + crash restart
│   ├── cdpProxy.ts             # HTTP/WS server + auth dispatch
│   ├── cdpInterceptor.ts       # Per-tenant CDP filtering
│   ├── sessionManager.ts       # BrowserContext isolation
│   ├── sessionStore.ts         # Session persistence (SQLite)
│   ├── scriptRunner.ts         # VM sandbox script execution
│   ├── contentExtractor.ts     # Page content extraction
│   ├── keyStore.ts             # API key management (SQLite)
│   ├── rateLimiter.ts          # Sliding window rate limiter
│   ├── vpnManager.ts           # VPN slot API client
│   ├── cookieConsent.ts        # Cookie consent automation
│   ├── aiService.ts            # OpenAI script generation
│   └── pageWrapper.ts          # Playwright Page proxy wrapper
├── routes/
│   ├── helpers.ts              # Shared route utilities
│   ├── admin.ts                # /admin/* handlers
│   ├── vpn.ts                  # /vpn/* handlers
│   ├── sessions.ts             # /sessions/* handlers
│   ├── scripts.ts              # /run, /demos, /ai/generate
│   ├── content.ts              # /get/content, /screenshot
│   └── cdp.ts                  # /json/*, /cdp
├── tests/
│   ├── rateLimiter.test.ts
│   ├── scriptRunner.test.ts
│   ├── browserLauncher.test.ts
│   ├── contentExtractor.test.ts
│   ├── keyStore.test.ts
│   ├── sessionStore.test.ts
│   └── logger.test.ts
└── public/
    ├── index.html              # Dashboard UI
    └── admin.html              # Admin panel
```
