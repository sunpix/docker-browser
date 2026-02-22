# Container-Per-Tenant Architecture

## Context

Currently all tenants share a single Docker container. `tenantBrowser.ts` spawns child processes (Xvfb, openbox, x11vnc, Brave) per tenant. This works but has no resource isolation — one runaway browser can OOM all tenants, and all processes share the same PID/filesystem namespace.

**Goal**: Each tenant gets its own Docker container with resource limits, while preserving the existing VPN slot system.

## Why shared network namespace

The WireGuard container runs a VPN slot system with per-tenant SOCKS5 proxies (`10.200.{i}.2:1080`) inside Linux network namespaces. These are only reachable from within WireGuard's network namespace. The VPN API runs at `127.0.0.1:9980`.

A separate Docker bridge network would break VPN slot access entirely. Instead, all browser containers share WireGuard's network namespace via `network_mode: container:<wireguard-id>`. This means:

- SOCKS5 proxies remain directly reachable
- VPN API remains at localhost:9980
- Port allocation logic stays the same (unique ports per container)
- All routing stays `127.0.0.1:${port}` — minimal code changes

**What we gain** over current process-in-container:
- Per-container memory/CPU limits (Docker `--memory`, `--cpus`)
- Filesystem isolation (separate rootfs)
- Process isolation (container boundary)
- Independent container restarts without affecting others
- Docker-native health checks and monitoring
- Clean lifecycle: no zombie process risk

**What we don't gain** (same as current):
- Network isolation between tenants (shared namespace)
- Standard ports per container (still need unique ports)

## Architecture

```
WireGuard container (owns network namespace, port 9941 exposed)
  ├── VPN API (127.0.0.1:9980)
  ├── VPN slots (10.200.{i}.2:1080 SOCKS5)
  │
  ├── Proxy container (network_mode: container:wireguard)
  │   └── Node.js on :3000, manages containers via Docker API
  │
  ├── Browser container 1 (network_mode: container:wireguard)
  │   ├── Xvfb :100, VNC 5901, CDP 9223
  │   └── Brave --proxy-server=socks5://10.200.0.2:1080
  │
  └── Browser container 2 (network_mode: container:wireguard)
      ├── Xvfb :101, VNC 5902, CDP 9224
      └── Brave --proxy-server=socks5://10.200.1.2:1080
```

## File changes

### New files

| File | Purpose |
|------|---------|
| `browser/server/services/containerManager.ts` | Replaces `tenantBrowser.ts` — Docker container lifecycle via dockerode |
| `browser/server/services/displayStack.ts` | Extracted Xvfb/openbox/x11vnc/autocutsel spawn functions (shared by `browser-mode.ts`) |
| `browser/server/browser-mode.ts` | Browser-mode entry — reuses `displayStack.ts` + `browserLauncher.ts` for single-container browser operation |

### Modified files

| File | Change |
|------|--------|
| `docker-compose.yml` | Add Docker socket mount (`/var/run/docker.sock`), add `MODE: proxy` env var |
| `browser/entrypoint.sh` | Add `MODE` detection: `proxy` (default) vs `browser` (runs `browser-mode.ts`) |
| `browser/server/index.ts` | Import `containerManager.ts` instead of `tenantBrowser.ts`, call `initContainerManager()` at startup |
| `browser/server/services/cdpProxy.ts` | Update import path: `tenantBrowser.js` → `containerManager.js` |
| `browser/server/services/sessionManager.ts` | Update import path: `tenantBrowser.js` → `containerManager.js` |
| `browser/server/routes/admin.ts` | Update import path: `tenantBrowser.js` → `containerManager.js` |
| `browser/server/routes/vpn.ts` | Update import path: `tenantBrowser.js` → `containerManager.js` |
| `browser/server/routes/cdp.ts` | Update import path: `tenantBrowser.js` → `containerManager.js` |
| `browser/server/services/types.ts` | Update `TenantSlot` interface: replace process references with `containerId` |
| `browser/server/package.json` | Add `dockerode` + `@types/dockerode` dependencies |
| `.env` | Add `MAX_TENANTS`, `CONTAINER_MEMORY_MB`, `CONTAINER_CPUS` |

### Files that DON'T change (key insight)

These stay untouched because routing remains `127.0.0.1:${port}` and they don't import `tenantBrowser`:

- `cdpInterceptor.ts` — receives `getBrowserWsBase()` callback from `cdpProxy.ts`, no direct tenant import
- `vpnManager.ts` — still talks to `127.0.0.1:9980`, called *by* containerManager (not the reverse)
- `browserLauncher.ts` — reused inside browser containers via `browser-mode.ts`, unchanged
- `sessionStore.ts` — pure SQLite persistence, no tenant import
- `scriptRunner.ts` — works through `sessionManager.ts`, no tenant import
- `contentExtractor.ts` — pure content extraction utility, no tenant import
- `keyStore.ts` — API key CRUD, no tenant import
- `rateLimiter.ts` — per-endpoint limiting, no tenant import
- `cookieConsent.ts` — cookie handling, no tenant import
- `routes/sessions.ts` — works through `sessionManager.ts`
- `routes/scripts.ts` — works through `scriptRunner.ts`
- `routes/content.ts` — works through `contentExtractor.ts`

### Deleted files

| File | Reason |
|------|--------|
| `browser/server/services/tenantBrowser.ts` | Replaced by `containerManager.ts` |

## Import dependency map

All 6 files that currently import from `tenantBrowser.ts` (verified via grep):

```
index.ts              → startCleanup, stopCleanup, destroyAll, getTenantsHealth
cdpProxy.ts           → getOrCreateTenant, getTenant, isTenantRunning
sessionManager.ts     → getOrCreateTenant, getTenant, touchTenant
routes/admin.ts       → destroyTenant, purgeTenant
routes/vpn.ts         → getTenant, switchTenantVpn
routes/cdp.ts         → getOrCreateTenant
```

All these switch from `'./tenantBrowser.js'` to `'./containerManager.js'` (or `'../services/containerManager.js'` for route files). No other code changes needed — same function names, same signatures.

## containerManager.ts

**Same export API** as `tenantBrowser.ts` — drop-in replacement. All 11 exports preserved:

```typescript
// --- Existing API (same signatures as tenantBrowser.ts) ---
getOrCreateTenant(tenantId, opts?)          → Promise<TenantSlot>
getTenant(tenantId)                         → TenantSlot | undefined
isTenantRunning(tenantId)                   → boolean
touchTenant(tenantId)                       → void
destroyTenant(tenantId)                     → Promise<void>
purgeTenant(tenantId)                       → Promise<void>
switchTenantVpn(tenantId, newConfig)        → Promise<VpnSwitchResult>
getTenantsHealth()                          → TenantHealthInfo[]
startCleanup()                              → void
stopCleanup()                               → void
destroyAll()                                → Promise<void>

// --- New ---
initContainerManager()                      → Promise<void>  // verify Docker, recover orphans
```

### Updated TenantSlot (types.ts)

Replace process references with `containerId`:

```typescript
export interface TenantSlot {
  tenantId: string;
  display: number;
  vncPort: number;
  cdpPort: number;
  userDataDir: string;
  vncPassword: string;
  containerId: string | null;      // NEW: Docker container ID (replaces process refs)
  // REMOVED: xvfbProcess, openboxProcess, vncProcess, autocutselProcs, browserHandle
  vpnSlot: VpnSlotInfo | null;
  vpnConfig: string | null;
  lastAccess: number;
  starting: boolean;
  stopped: boolean;
}
```

Also add `containerId` to `TenantHealthInfo`:

```typescript
export interface TenantHealthInfo {
  tenantId: string;
  display: number;
  cdpPort: number;
  vncPort: number;
  containerId: string | null;      // NEW
  running: boolean;
  starting: boolean;
  lastAccess: number;
  idleMinutes: number;
  vpn: { config: string; socksProxy: string } | null;
}
```

### Container creation flow (replaces `createTenant()`)

1. Check `tenants.size < MAX_TENANTS` — reject with 503 if at capacity
2. `allocatePorts()` — same sequential logic as current (display/VNC/CDP)
3. VPN assignment — same logic as current `createTenant()`:
   - Load saved VPN preference via `loadTenantVpnPref(tenantId)`
   - `assignSlot(tenantId, vpnConfig)` with eviction fallback via `evictOldestVpn()`
   - Wait `VPN_SETTLE_DELAY_MS` for tunnel to stabilize
4. Find WireGuard container ID: `docker.listContainers({ filters: { label: ['com.docker.compose.service=wireguard'] } })`
5. Create Docker container:
   - **Image**: pre-built `frontbrowser` image (same image, `MODE=browser`)
   - **Env**: `MODE=browser`, `DISPLAY_NUM=${display}`, `VNC_PORT=${vncPort}`, `CDP_PORT=${cdpPort}`, `VNC_PASSWORD=${password}`, `SOCKS_PROXY=${vpnSlot.socksProxy}`, `SCREEN_WIDTH`, `SCREEN_HEIGHT`, `TZ`
   - **NetworkMode**: `container:${wireguardContainerId}`
   - **Memory**: `CONTAINER_MEMORY_MB * 1024 * 1024`
   - **NanoCpus**: `CONTAINER_CPUS * 1e9`
   - **ShmSize**: 2GB
   - **CapAdd**: `['SYS_ADMIN']`
   - **Labels**: `{ 'frontbrowser.tenant': tenantId, 'frontbrowser.managed': 'true' }`
   - **Binds**: `['frontbrowser-data-${tenantId}:/home/user/.config']`
6. Start container, poll `http://127.0.0.1:${cdpPort}/json/version` until ready (30s timeout)
7. Store TenantSlot

### Destroy flow (replaces `destroyTenantSlot()`)

1. `releaseSlot(tenantId)` — release VPN slot (same as current)
2. `container.stop({ t: 10 })` — graceful stop
3. `container.remove({ force: true })` — cleanup
4. Remove from `tenants` Map

### Purge flow (same as current `purgeTenant()`)

1. `destroyTenant(tenantId)` — destroy container + release VPN
2. Remove tenant data volume `frontbrowser-data-${tenantId}`
3. `deleteTenantSessions(tenantId)` — clean DB
4. `deleteTenantVpnPref(tenantId)` — clean DB

### VPN switch flow (replaces `switchTenantVpn()`)

Must handle all 3 paths from the current implementation:

**Path 1 — Hot-swap** (existing VPN → different VPN):
1. Try `reconfigSlot(tenantId, newConfig)` — changes WireGuard config without disruption
2. If hot-swap succeeds: update slot, save pref, no container restart
3. If hot-swap fails: fall back to Path 2 (full switch)

**Path 2 — Full switch** (no VPN → VPN, or hot-swap fallback):
1. `switchSlot(tenantId, newConfig)` or `assignSlot(tenantId, newConfig)` with eviction fallback
2. Stop and remove current container
3. Create new container with updated `SOCKS_PROXY` env var
4. Save VPN preference

**Path 3 — Disconnect** (VPN → no VPN):
1. `releaseSlot(tenantId)` — free VPN slot
2. Stop and remove current container
3. Create new container without `SOCKS_PROXY`
4. Delete VPN preference

### VPN eviction (same logic as current `evictOldestVpn()`)

When max VPN slots reached:
1. Find oldest idle tenant with VPN (excluding requesting tenant)
2. `releaseSlot(oldestTenantId)` — free their VPN slot
3. Stop and remove their container
4. Recreate their container without `SOCKS_PROXY`
5. Now assign the freed slot to the requesting tenant

### Startup recovery (`initContainerManager()`)

1. `docker.ping()` — verify Docker is available
2. List containers with label `frontbrowser.managed=true`
3. Running ones: re-register into `tenants` Map (inspect for ports/display from env)
4. Dead/stopped ones: remove them

### Health monitoring

Every 30s, check each container's CDP endpoint via `http://127.0.0.1:${cdpPort}/json/version`. After 3 consecutive failures, restart container via `container.restart()`.

### isTenantRunning check

```typescript
export function isTenantRunning(tenantId: string): boolean {
  const slot = tenants.get(tenantId);
  if (!slot || slot.stopped || !slot.containerId) return false;
  // Check container state via Docker API (cached, refreshed by health monitor)
  return containerStates.get(slot.containerId) === 'running';
}
```

## displayStack.ts

Extracted from `tenantBrowser.ts` — the 4 display-stack spawn functions that `browser-mode.ts` will reuse:

```typescript
export function spawnXvfb(display: number, width: number, height: number): ChildProcess
export function spawnOpenbox(display: number): ChildProcess
export function spawnVnc(display: number, vncPort: number, password: string): ChildProcess
export function spawnAutocutsel(display: number): ChildProcess[]
export function waitForDisplay(display: number, timeoutMs?: number): Promise<void>
```

These are small (~15 lines each) `child_process.spawn` wrappers. Extracting them avoids code duplication between `containerManager.ts` (which no longer uses them) and `browser-mode.ts` (which needs them).

## browser-mode.ts

Node.js script run inside browser containers via `tsx`. Reuses existing code:

```typescript
import { spawnXvfb, spawnOpenbox, spawnVnc, spawnAutocutsel, waitForDisplay } from './services/displayStack.js';
import { launchBrowser } from './services/browserLauncher.js';

// Reads config from environment (set by containerManager when creating container)
const DISPLAY = parseInt(process.env.DISPLAY_NUM!) || 0;
const VNC_PORT = parseInt(process.env.VNC_PORT!) || 5900;
const CDP_PORT = parseInt(process.env.CDP_PORT!) || 9222;
const VNC_PASSWORD = process.env.VNC_PASSWORD || 'changeme';
const SOCKS_PROXY = process.env.SOCKS_PROXY || undefined;
const SCREEN_WIDTH = parseInt(process.env.SCREEN_WIDTH!) || 1920;
const SCREEN_HEIGHT = parseInt(process.env.SCREEN_HEIGHT!) || 1080;

// 1. Start display stack
const xvfb = spawnXvfb(DISPLAY, SCREEN_WIDTH, SCREEN_HEIGHT);
await waitForDisplay(DISPLAY);
spawnOpenbox(DISPLAY);
spawnAutocutsel(DISPLAY);
spawnVnc(DISPLAY, VNC_PORT, VNC_PASSWORD);

// 2. Launch browser with crash auto-restart
async function startBrowser() {
  const handle = await launchBrowser({
    display: DISPLAY,
    cdpPort: CDP_PORT,
    userDataDir: '/home/user/.config/chromium',
    proxyServer: SOCKS_PROXY,
  });
  handle.onExit(() => {
    console.log('Browser crashed, restarting in 2s...');
    setTimeout(startBrowser, 2000);
  });
}
await startBrowser();

// 3. Keep process alive (container PID 1)
process.on('SIGTERM', () => process.exit(0));
```

## docker-compose.yml changes

```yaml
services:
  browser:
    depends_on:
      - wireguard
    network_mode: "service:wireguard"
    build:
      context: ./browser
      args:
        PUID: 1000
        PGID: 1001
    environment:
      MODE: proxy                                        # NEW: proxy mode
    cap_add:
      - SYS_ADMIN
    restart: unless-stopped
    volumes:
      - ./browser:/home/user/browser
      - server-node-modules:/home/user/browser/server/node_modules
      - chrome-data:/home/user/.config
      - /var/run/docker.sock:/var/run/docker.sock        # NEW: Docker API access
    shm_size: 2gb
    mem_limit: 8gb
    env_file:
      - .env

  wireguard:
    # ... unchanged (keeps Traefik labels, caps, sysctls, etc.) ...
```

Two additions to the browser service: `MODE: proxy` env var, Docker socket mount. Everything else stays the same including `server-node-modules` volume, `mem_limit`, and `env_file`.

## entrypoint.sh changes

Add mode detection at the top:

```bash
MODE="${MODE:-proxy}"

if [ "$MODE" = "browser" ]; then
    # Same init as proxy mode: fix ownership, deploy openbox config, set timezone
    echo "Fixing ownership of browser profile directory..."
    mkdir -p /home/user/.config
    chown -R user:user /home/user/.config
    chmod -R 770 /home/user/.config

    mkdir -p /home/user/.config/openbox
    cp -f /opt/openbox-config/* /home/user/.config/openbox/
    chown -R user:user /home/user/.config/openbox

    mkdir -p /etc/brave/policies/managed
    echo '{"NewTabPageLocation":"about:blank"}' > /etc/brave/policies/managed/no-ntp.json

    echo "Setting timezone to $TZ..."
    echo $TZ | tee /etc/timezone
    ln -sf /usr/share/zoneinfo/$TZ /etc/localtime

    # Run browser-mode (tsx for TypeScript execution)
    exec su user -c "npx tsx /home/user/browser/server/browser-mode.ts"
fi

# ... existing proxy-mode code unchanged ...
```

## config.ts additions

Add to `config.ts`:

```typescript
maxTenants: parseInt(process.env.MAX_TENANTS || '') || 10,
containerMemoryMb: parseInt(process.env.CONTAINER_MEMORY_MB || '') || 2048,
containerCpus: parseFloat(process.env.CONTAINER_CPUS || '') || 1.0,
```

## Resource defaults

| Setting | Default | Env var |
|---------|---------|---------|
| Max tenants | 10 | `MAX_TENANTS` |
| Memory/container | 2048 MB | `CONTAINER_MEMORY_MB` |
| CPU/container | 1.0 cores | `CONTAINER_CPUS` |
| SHM/container | 2 GB | (hardcoded) |

## Implementation sequence

1. Add `dockerode` + `@types/dockerode` to `package.json`
2. Create `displayStack.ts` — extract Xvfb/openbox/VNC/autocutsel spawn functions from `tenantBrowser.ts`
3. Create `browser-mode.ts` — reuses `displayStack.ts` + `browserLauncher.ts`
4. Update `entrypoint.sh` — add `MODE` detection
5. Create `containerManager.ts` — Docker API wrapper with same 11-export API as `tenantBrowser.ts`
6. Update `types.ts` — replace process references with `containerId` in `TenantSlot`
7. Update `config.ts` — add `maxTenants`, `containerMemoryMb`, `containerCpus`
8. Update all 6 import sites (import path only, no API changes):
   - `index.ts`
   - `cdpProxy.ts`
   - `sessionManager.ts`
   - `routes/admin.ts`
   - `routes/vpn.ts`
   - `routes/cdp.ts`
9. Update `docker-compose.yml` — add Docker socket mount + `MODE: proxy`
10. Remove `tenantBrowser.ts`

## Verification

1. `./app.sh build` — builds the dual-mode image
2. `./app.sh start` — proxy starts in proxy mode, no browser containers yet
3. `curl http://localhost:9941/health` — proxy healthy, Docker available
4. Authenticated request → browser container spawns (~3-5s), visible in `docker ps`
5. VNC works at `/vnc` (bridges to container's VNC port via localhost)
6. CDP works via `connectOverCDP('http://localhost:9941?apiKey=...')`
7. Script execution via `/run`
8. Content extraction via `/get/content`
9. `docker stats` — each container shows memory/CPU with limits enforced
10. VPN switch via `/vpn/switch` — hot-swap works without container restart
11. Admin tenant destroy via `DELETE /admin/tenants/:id` — container stopped + removed
12. Admin tenant purge via `DELETE /admin/tenants/:id/purge` — container + data volume + sessions removed
13. Idle timeout → container stopped + removed + VPN slot released
14. Kill a browser container manually → proxy detects, recreates on next request
15. Restart proxy → running browser containers re-registered (no restart needed)
