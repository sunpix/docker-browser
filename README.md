# FrontBrowser

Multi-tenant browser automation as a service. Spin up isolated Brave browsers on demand, drive them with Playwright over CDP, extract LLM-friendly content, run autonomous agents, or build deterministic scrapers — all behind a single HTTP endpoint.

---

## What it is

FrontBrowser exposes real Brave browsers running inside a Docker container as a remotely controllable resource. Each API key gets its own:

- Brave browser process
- Virtual display (Xvfb) + window manager (openbox)
- Live VNC viewer (proxied through the HTTP server)
- WireGuard VPN tunnel (Mullvad) with a dedicated SOCKS5 namespace
- On-disk Chromium profile (cookies, extensions, history)

Browsers spawn lazily on the first request from a key and are torn down after an idle TTL. There is no "warm pool" — you pay startup cost (~3-5s) only on cold starts.

---

## When to use what

| You want to… | Use | Cost |
|---|---|---|
| Read a page (Markdown / HTML / JSON / links / a11y tree) | `GET /get/content?url=…` | Lowest — one HTTP call, no LLM tokens |
| Run a known sequence (click, fill, scrape) | `POST /run` with a Playwright snippet | Low — VM-sandboxed JS, no LLM |
| Repeat the same extraction on a known site | `/scraper` — generate once, replay forever | Pays back: one-time LLM cost, then deterministic |
| Explore / "figure out how to…" | `/agent` — AI loop with tools | Highest — LLM thinks each step |
| Full programmatic control (multi-page, network intercept, screenshots) | Playwright `connectOverCDP()` | Direct CDP, you write the loop |
| Watch a live session | `/vnc` | Browser via noVNC in a tab |

**Rule of thumb:** start at the top of this table and move down only when you hit a wall.

---

## Architecture

```
                           ┌──────────────────────────────────────────┐
                           │   Docker host (port 9941 → 3000)         │
                           │                                          │
   HTTP / WebSocket  ───▶  │   Node.js proxy (cdpProxy.ts)            │
   (per-tenant API key)    │   ├─ Auth + rate limiter                 │
                           │   ├─ Route dispatch                      │
                           │   └─ VNC ↔ WS bridge                     │
                           │                                          │
                           │   ┌─ Tenant A ──────────────────┐        │
                           │   │ Xvfb :100 + VNC :5901       │        │
                           │   │ Brave  → CDP :9223          │        │
                           │   │ Profile /tenants/A/         │        │
                           │   │ Sessions: default, login    │        │
                           │   └──┬──────────────────────────┘        │
                           │      │ SOCKS5 10.200.0.2:1080            │
                           │      ▼                                   │
                           │   ┌─ vpn-0 namespace ─────────────┐      │
                           │   │ WireGuard → nl-ams-wg-003     │      │
                           │   └───────────────────────────────┘      │
                           │                                          │
                           │   ┌─ Tenant B ──────────────────┐        │
                           │   │ Xvfb :101 + VNC :5902 …     │        │
                           │   └─────────────────────────────┘        │
                           └──────────────────────────────────────────┘
```

Two Docker services: `browser` (Node.js + Brave + per-tenant display stacks) and `wireguard` (WireGuard + microsocks, manages VPN slots).

---

## Isolation model — three layers

Understanding which layer you're working at matters when you reason about cookies, storage, IP, and cost.

### 1. Tenant = API key (browser-level isolation)

One **tenant** per API key. A tenant owns:

- A `chromium` profile directory at `/home/user/.config/tenants/{tenantId}/chromium`
- A virtual display, a VNC server, and a Brave process
- A VPN slot (one Mullvad endpoint, one SOCKS5 proxy)
- Persisted cookies / localStorage in a SQLite-backed session store

Tenants are fully isolated from each other — different IPs, different profiles, different processes. You can't accidentally leak state between tenants.

**Lifecycle:** created lazily on the first request from a key (`tenantBrowser.ts:getOrCreateTenant`). Destroyed after `TENANT_TTL_MINUTES` (default 60) of inactivity, or via `DELETE /admin/tenants/:id`. On restart, the profile dir persists but the running processes don't.

### 2. Session = BrowserContext (within a tenant)

Inside a tenant, you can have multiple **sessions**. A session is a Playwright `BrowserContext` — its own cookie jar, localStorage, and pages. Use sessions when you need parallel logins or isolated state within the same tenant.

- Default session: omit the `session` parameter → uses `"default"`
- Named session: pass `?session=my-login` → creates or attaches to a separate context
- State persists across server restarts (SQLite), expires after `PERSIST_TTL_DAYS` (7d)

**When a new BrowserContext is created** (`sessionManager.ts:getOrCreateContext`):

1. First request with a given `(tenantId, sessionId)` pair → new `BrowserContext`
2. Previous context for that pair was closed / TTL-expired → new context, possibly hydrated from persisted `storageState`
3. The CDP connection was lost and reestablished → contexts are rebuilt on demand

Otherwise the existing context is reused and its `lastAccess` is refreshed.

### 3. VPN slot = network namespace (host-level)

The `wireguard` container runs up to `MAX_VPN_SLOTS` (default 5, Mullvad device-key limit) parallel WireGuard tunnels, each in its own Linux network namespace with a microsocks SOCKS5 server. The `browser` container reaches them via veth pairs at `10.200.{i}.2:1080`.

- VPN config is picked at tenant creation (`?vpn=nl-ams-wg-003` or auto round-robin)
- Stored as a tenant preference and restored on next cold start
- Can be hot-swapped via `POST /vpn/switch` (no browser restart when reconfiguring an existing slot)
- When the slot pool is full, the oldest idle tenant is evicted (its VPN is released, browser restarted without proxy)

---

## Quick start

```bash
# 1. Configure
cp .env.example .env
# Set ADMIN_KEY (random string) and OPENAI_API_KEY

# 2. Build + run
./app.sh build
./app.sh start

# 3. Create a tenant key via the admin panel
open http://localhost:9941/admin
# (or POST /admin/keys with header X-API-Key: $ADMIN_KEY)

# 4. Use the key
curl "http://localhost:9941/get/content?url=https://example.com&format=markdown&apiKey=fb_..."
```

That's it. The browser spawns on the first request and is ready for the second.

---

## Common patterns

### Read a page as Markdown (cheapest)

```bash
curl "http://localhost:9941/get/content?url=https://example.com&format=markdown&apiKey=$KEY"
```

Supported `format`: `markdown`, `html`, `simple-html`, `json`, `links`, `atree`.
Supported `scope`: `article` (defuddle-extracted main content), `full` (whole page), `interactive` (focused elements only — a11y mode).

### Run a Playwright snippet

```bash
curl -X POST http://localhost:9941/run \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{
    "code": "await page.goto(\"https://news.ycombinator.com\"); return await page.title();",
    "timeout": 15000,
    "session": "default"
  }'
```

The sandbox exposes `page`, `context`, `console.log` (captured into `output`), and — in scraper mode — `llm.extract()` and `openTab(url)`.

### Connect with Playwright directly

```js
import { chromium } from 'playwright-core';
const browser = await chromium.connectOverCDP(`http://localhost:9941?apiKey=${KEY}`);
const ctx = browser.contexts()[0];        // default BrowserContext
const page = await ctx.newPage();
await page.goto('https://example.com');
```

For named sessions over CDP, pass `?session=my-login` in the URL.

### Build a reusable scraper

1. Open `/scraper` → describe the site + the fields you want
2. The agent generates a strategy (Playwright code + a validator)
3. Test, optionally heal failures with one click
4. Run later via `POST /scraper/:id/run` — no LLM call needed

Scrapers are stored in SQLite with version history; old strategies can be diffed and reverted.

### Drive with the built-in agent

```bash
curl -X POST http://localhost:9941/agent/run \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"prompt": "Find the cheapest flight from AMS to BCN next Friday"}'
# returns {"taskId": "..."}
# subscribe to /agent/stream/:taskId for SSE updates
```

The agent uses Vercel AI SDK v6 with `generateText` + tool loop. Default model `gpt-5.2` (override via `AGENT_MODEL`). Tools: `navigate`, `click`, `type`, `read_content`, `screenshot`, `done`, plus tab management.

---

## HTTP API reference

Three auth levels:

- **None** — `/health`, `/`, `/admin`, `/agent`, `/scraper` (HTML; client-side auth)
- **Tenant key** — `X-API-Key: fb_…` header or `?apiKey=fb_…` query
- **Admin key** — `X-API-Key: $ADMIN_KEY` header

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | none | Service + tenant health JSON |
| GET | `/` | none | Web dashboard |
| GET | `/admin` | none | Admin panel (JS-gated by `ADMIN_KEY`) |
| GET | `/admin/keys` | admin | List tenant API keys |
| POST | `/admin/keys` | admin | Create tenant key (`{ label }`) |
| DELETE | `/admin/keys/:id[?permanent]` | admin | Revoke or delete |
| DELETE | `/admin/tenants/:id` | admin | Destroy a tenant + purge data |
| GET | `/admin/vpn/*` | admin | VPN slot admin |
| GET | `/me` | tenant | Resolves current tenant identity |
| GET | `/vnc` | tenant | Live noVNC viewer for tenant browser |
| WS | `/vnc/ws` | tenant | VNC WebSocket bridge |
| WS | (any other) | tenant | CDP WebSocket proxy → tenant browser |
| GET | `/json/*` | tenant | CDP discovery (used by `connectOverCDP`) |
| GET | `/cdp` | tenant | CDP endpoint info |
| GET | `/get/content` | tenant | Page content (`url`, `format`, `scope`, `session`) |
| GET | `/screenshot` | tenant | PNG of current page |
| POST | `/run` | tenant | Run JS snippet — rate limited |
| GET | `/demos` | tenant | Demo script catalog |
| POST | `/ai/generate` | tenant | AI-generated snippet from prompt — rate limited |
| GET | `/sessions` | tenant | List active sessions |
| DELETE | `/sessions/:id` | tenant | Destroy a session |
| POST | `/sessions/:id/focus` | tenant | Bring session's page to front (visible in VNC) |
| GET | `/vpn/configs` | tenant | List Mullvad config names |
| GET | `/vpn/slots` | tenant | List active VPN slots |
| GET | `/vpn/status` | tenant | Current tenant's VPN |
| POST | `/vpn/switch` | tenant | Switch VPN — rate limited |
| POST | `/agent/run` | tenant | Start agent task |
| GET | `/agent/stream/:id` | tenant | SSE stream of agent steps |
| GET | `/agent/status/:id` | tenant | Agent task snapshot |
| POST | `/agent/abort/:id` | tenant | Cancel running agent |
| GET | `/agent/tasks` | tenant | List recent tasks |
| GET/POST/DELETE | `/scraper`, `/scraper/:id`, `/scraper/:id/run`, `/scraper/:id/heal`, `/scraper/:id/strategy` | tenant | Scraper CRUD + run + auto-heal |

Most endpoints accept `?session=name` to target a specific BrowserContext. Endpoints that trigger tenant creation (`/run`, `/get/content`, `/json/*`, `/vnc`) accept `?vpn=nl-ams-wg-003`.

---

## Configuration

All via `.env`:

| Variable | Default | Description |
|---|---|---|
| `ADMIN_KEY` | — | Required. Master key for `/admin/*` |
| `OPENAI_API_KEY` | — | Used by `/ai/generate`, `/scraper`, `/agent` |
| `AGENT_MODEL` | `gpt-5.2` | Model for the agent loop |
| `AI_MODEL` | `gpt-5-nano` | Model for content scoring / ad-hoc generation |
| `API_PORT` | `3000` | Internal proxy port (host maps to `9941`) |
| `API_URL` | `http://localhost:9941` | External URL (used for CORS) |
| `SCREEN_WIDTH` / `SCREEN_HEIGHT` | `1920` / `1080` | Virtual display size |
| `TENANT_TTL_MINUTES` | `60` | Idle minutes before tenant destruction |
| `MAX_VPN_SLOTS` | `5` | Concurrent WireGuard tunnels |
| `VPN_API_PORT` | `9980` | Internal VPN slot API (wireguard container) |
| `NODE_ENV` | `development` | `development` enables `tsx watch` hot-reload |
| `TZ` | `Europe/Amsterdam` | Timezone |

---

## Connecting AI tools

The proxy is just HTTP — anything that can `curl` can drive it.

**Simple LLM clients (Claude, ChatGPT with tools, etc.):** expose `/get/content` as a single "fetch URL" tool. Covers most "read a webpage" use cases at near-zero cost.

**LangChain / LlamaIndex / custom agents:** wrap `/run` for actions and `/get/content` for reads. The tenant key buys you isolation per agent or per user.

**MCP / Cursor / Claude Desktop:** not yet built-in. A thin MCP server that maps `fetch_content`, `run_script`, `list_scrapers`, `run_scraper` to the corresponding HTTP endpoints would expose FrontBrowser natively to any MCP-capable host.

**n8n / Zapier / cron pipelines:** call a pre-built scraper's `/scraper/:id/run` for cheap, deterministic, structured output.

---

## Development

The `browser/server/` directory is bind-mounted into the container with `tsx watch`, so code changes hot-reload without rebuilding. `node_modules` lives in a named volume to avoid native-module ABI mismatches.

```bash
./app.sh dev               # start + follow logs
./app.sh logs-browser      # tail browser service
./app.sh shell             # exec into browser container

# Inside container or from browser/server/:
npm test                   # vitest, 56 tests, ~1s
npm run typecheck          # tsc --noEmit
```

Tests live in `browser/server/tests/`. Add tests when changing `rateLimiter`, `scriptRunner`, `browserLauncher`, `contentExtractor`, `keyStore`, `sessionStore`, or `logger` — these all have existing suites.

**Common gotchas:**

- TypeScript imports must use `.js` extensions (Node16 module resolution).
- `zod` is pinned to v3 — Vercel AI SDK v6 still chokes on v4.
- `npm install` needs `--legacy-peer-deps` (defuddle/jsdom peer conflict).
- After adding dependencies, also run `npm install` *inside* the container — the `server-node-modules` volume is independent from image builds.

---

## Project layout

```
browser/
├── Dockerfile              # Node 18 + Brave + display stack
├── server/
│   ├── index.ts            # Entry point
│   ├── services/           # tenant, browser, session, vpn, content, ai, rate-limit, …
│   ├── routes/             # admin, vpn, sessions, scripts, content, cdp, agent, scraper
│   ├── tests/              # vitest
│   └── public/             # dashboard, admin, agent, scraper HTML
└── extensions/             # Auto-loaded Brave extensions

wireguard/
├── Dockerfile              # WireGuard + microsocks
├── vpn-slots.sh            # Slot lifecycle
├── vpn-api.sh              # socat HTTP API on :9980
└── mullvad/                # Mullvad WireGuard configs

docker-compose.yml
app.sh                      # Lifecycle script
.env
CLAUDE.md                   # Detailed dev notes for Claude Code
```
