# Plan: Admin Key Management Page

## Context

The multi-tenant key system is implemented with REST endpoints (`/admin/keys`), but there's no web UI. We need an admin dashboard page where an admin can log in with the `ADMIN_KEY` and manage API keys (list, create, revoke).

## Approach

### 1. NEW: `browser/server/public/admin.html`

A self-contained HTML page matching the existing dashboard's design system (Tailwind CSS CDN, Alpine.js, dark zinc theme).

**Flow:**
- Page loads → shows a login form asking for the admin key
- On submit, tests the key against `GET /admin/keys`
- If valid, stores the admin key in `sessionStorage` and shows the management UI
- If invalid, shows error

**Management UI:**
- Header bar with "FrontBrowser Admin" branding + logout button
- Keys table showing: label, key prefix, created date, status (active/revoked), actions
- "Create Key" button → inline form (label input) → on submit calls `POST /admin/keys` → shows the full key **once** in a copy-able alert/modal (since it's never shown again)
- "Revoke" button per key → confirmation → calls `DELETE /admin/keys/:id`
- Auto-refreshes key list after mutations

### 2. MODIFY: `browser/server/services/cdpProxy.mjs`

Add route for `GET /admin` → serves `admin.html`. This goes inside the admin section (after `validateAdminKey`), but actually the page itself needs to load without auth (the page handles auth client-side via API calls). So instead:

- `GET /admin` — serves `admin.html` **without** auth (the page authenticates via JS)
- The existing `GET/POST/DELETE /admin/keys` endpoints already handle auth server-side

## Files

| File | Action |
|------|--------|
| `browser/server/public/admin.html` | **Create** — admin key management page |
| `browser/server/services/cdpProxy.mjs` | **Modify** — add `GET /admin` route (no auth, serves static HTML) |

## Verification

1. Navigate to `http://localhost:9941/admin`
2. Enter admin key → see key list
3. Create a new key → see full key displayed, key appears in list
4. Revoke a key → key shows as revoked
5. Wrong admin key → error message
