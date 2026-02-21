# Container-Per-Tenant Architecture

## Context

Currently all tenants share a single Docker container. `tenantBrowser.mjs` spawns child processes (Xvfb, openbox, x11vnc, Brave) per tenant. This works but has no resource isolation — one runaway browser can OOM all tenants, and all processes share the same PID/filesystem namespace.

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
| `browser/server/services/containerManager.mjs` | Replaces `tenantBrowser.mjs` — Docker container lifecycle via dockerode |
| `browser/server/browser-mode.mjs` | Browser-mode entry — reuses `browserLauncher.mjs` + spawn functions for Xvfb/openbox/VNC/autocutsel |

### Modified files

| File | Change |
|------|--------|
| `docker-compose.yml` | Add Docker socket mount (`/var/run/docker.sock`), keep `network_mode: service:wireguard` |
| `browser/entrypoint.sh` | Add `MODE` detection: `proxy` (current) vs `browser` (runs `browser-mode.mjs`) |
| `browser/server/index.mjs` | Import `containerManager.mjs` instead of `tenantBrowser.mjs`, call `initContainerManager()` |
| `browser/server/package.json` | Add `dockerode` dependency |
| `.env` | Add `MAX_TENANTS`, `CONTAINER_MEMORY_MB`, `CONTAINER_CPUS` |

### Files that DON'T change (key insight)

These stay untouched because routing remains `127.0.0.1:${port}`:

- `cdpProxy.mjs` — still connects to `127.0.0.1:${slot.vncPort}` and `127.0.0.1:${slot.cdpPort}`
- `sessionManager.mjs` — still connects via `chromium.connectOverCDP('http://127.0.0.1:${slot.cdpPort}')`
- `cdpInterceptor.mjs` — still uses `ws://127.0.0.1:${slot.cdpPort}`
- `vpnManager.mjs` — still talks to `127.0.0.1:9980`
- `browserLauncher.mjs` — reused inside browser containers, unchanged

### Deleted files

| File | Reason |
|------|--------|
| `browser/server/services/tenantBrowser.mjs` | Replaced by `containerManager.mjs` |

## containerManager.mjs

**Same export API** as `tenantBrowser.mjs` — drop-in replacement:

```
getOrCreateTenant(tenantId, opts?)  → TenantSlot
getTenant(tenantId)                 → TenantSlot | undefined
isTenantRunning(tenantId)           → boolean
touchTenant(tenantId)
destroyTenant(tenantId)
getTenantsHealth()                  → health array
startCleanup()
stopCleanup()
destroyAll()
initContainerManager()              → NEW: verify Docker connection, recover orphans
```

**TenantSlot** shape (compatible with current consumers):

```javascript
{
  tenantId,
  display,          // same as now: 100, 101, 102, ...
  vncPort,          // same as now: 5901, 5902, ...
  cdpPort,          // same as now: 9223, 9224, ...
  vncPassword,
  containerId,      // NEW: Docker container ID
  vpnSlot,          // same as now: { slotId, config, socksProxy }
  vpnConfig,        // same as now
  lastAccess,
  starting,
  stopped,
}
```

**Container creation flow** (replaces `createTenant()`):

1. Check `tenants.size < MAX_TENANTS` — reject with 503 if at capacity
2. `allocatePorts()` — same sequential logic as current (display/VNC/CDP)
3. `assignSlot(tenantId, vpnConfig)` — same VPN slot assignment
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

**Destroy flow** (replaces `destroyTenantSlot()`):

1. `releaseSlot(tenantId)` — release VPN slot (same as current)
2. `container.stop({ t: 10 })` — graceful stop
3. `container.remove({ force: true })` — cleanup
4. Remove from `tenants` Map

**Startup recovery** (`initContainerManager()`):

1. `docker.ping()` — verify Docker is available
2. List containers with label `frontbrowser.managed=true`
3. Running ones: re-register into `tenants` Map (inspect for ports/display from env)
4. Dead/stopped ones: remove them

**Health monitoring**: Every 30s, check each container's CDP endpoint. After 3 consecutive failures, restart container via `container.restart()`.

## browser-mode.mjs

Node.js script that reuses existing code — single source of truth for browser args:

```javascript
// Reads display/ports/proxy from environment variables
const DISPLAY = parseInt(process.env.DISPLAY_NUM) || 0;
const VNC_PORT = parseInt(process.env.VNC_PORT) || 5900;
const CDP_PORT = parseInt(process.env.CDP_PORT) || 9222;
const VNC_PASSWORD = process.env.VNC_PASSWORD || 'changeme';
const SOCKS_PROXY = process.env.SOCKS_PROXY || undefined;

// Reuses spawn functions (extracted from tenantBrowser.mjs patterns):
// spawnXvfb(display), spawnOpenbox(display), spawnVnc(display, port, password), spawnAutocutsel(display)

// Reuses launchBrowser() from browserLauncher.mjs:
// launchBrowser({ display, cdpPort, userDataDir: '/home/user/.config/chromium', proxyServer: SOCKS_PROXY })

// Handles Brave crash auto-restart (same pattern)
// Runs as foreground process (container PID 1 equivalent)
```

The Xvfb/openbox/VNC/autocutsel spawn functions are small (~15 lines each). Either:
- Extract them from `tenantBrowser.mjs` into a shared `displayUtils.mjs`, or
- Copy the patterns into `browser-mode.mjs` directly (they're simple `child_process.spawn` calls)

## docker-compose.yml changes

```yaml
services:
  browser:
    depends_on: [wireguard]
    network_mode: "service:wireguard"
    build:
      context: ./browser
      args: { PUID: 1000, PGID: 1001 }
    environment:
      MODE: proxy                              # NEW: proxy mode
    cap_add: [SYS_ADMIN]
    restart: unless-stopped
    volumes:
      - ./browser:/home/user/browser
      - chrome-data:/home/user/.config
      - /var/run/docker.sock:/var/run/docker.sock  # NEW: Docker API access
    shm_size: 2gb
    env_file: [.env]
```

Only two additions: `MODE: proxy` env var, Docker socket mount. Everything else stays the same.

## entrypoint.sh changes

Add mode detection at the top:

```bash
MODE="${MODE:-proxy}"

if [ "$MODE" = "browser" ]; then
    # Fix ownership, deploy openbox config, set timezone (same as current)
    # Then run browser-mode:
    exec su user -c "node /home/user/browser/server/browser-mode.mjs"
fi

# ... existing proxy-mode code unchanged ...
```

## Resource defaults

| Setting | Default | Env var |
|---------|---------|---------|
| Max tenants | 10 | `MAX_TENANTS` |
| Memory/container | 2048 MB | `CONTAINER_MEMORY_MB` |
| CPU/container | 1.0 cores | `CONTAINER_CPUS` |
| SHM/container | 2 GB | (hardcoded) |

## Implementation sequence

1. Add `dockerode` to `package.json`
2. Create `browser-mode.mjs` — extract/reuse Xvfb/openbox/VNC spawn patterns + `launchBrowser()`
3. Update `entrypoint.sh` — add `MODE` detection
4. Create `containerManager.mjs` — Docker API wrapper with same export API as `tenantBrowser.mjs`
5. Update `index.mjs` — import from `containerManager.mjs`
6. Update `docker-compose.yml` — add Docker socket mount + `MODE: proxy`
7. Remove `tenantBrowser.mjs`

## Verification

1. `./app.sh build` — builds the dual-mode image
2. `./app.sh start` — proxy starts in proxy mode, no browser containers
3. `curl http://localhost:9941/health` — proxy healthy, Docker available
4. Authenticated request → browser container spawns (~3-5s), visible in `docker ps`
5. VNC works at `/vnc` (bridges to container's VNC port via localhost)
6. CDP works via `connectOverCDP('http://localhost:9941?apiKey=...')`
7. Script execution via `/run`
8. `docker stats` — each container shows memory/CPU with limits enforced
9. Idle timeout → container stopped + removed + VPN slot released
10. Kill a browser container manually → proxy detects, recreates on next request
11. Restart proxy → running browser containers re-registered (no restart needed)
