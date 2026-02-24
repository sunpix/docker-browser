/**
 * Admin Route Handlers
 * All /admin/* API endpoints.
 */

import http from 'http';
import { createKey, listKeys, revokeKey, deleteKey } from '../services/keyStore.js';
import { destroyTenant, purgeTenant } from '../services/tenantBrowser.js';
import { listConfigs as listVpnConfigs, listSlotsWithTenants, reconnectSlot, reconfigSlot, findTenantBySlot, releaseSlot } from '../services/vpnManager.js';
import { getCacheStats, clearCache } from '../services/scraperStore.js';
import { config } from '../services/config.js';
import { readBody } from './helpers.js';
import type { IncomingMessage, ServerResponse } from 'http';

export async function handleAdminRequest(req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<void> {
  if (path === '/admin/keys' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(listKeys()));
    return;
  }

  if (path === '/admin/keys' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      if (!body.label) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Missing "label" field' }));
        return;
      }
      const key = createKey(body.label);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(key));
      return;
    } catch (err: any) {
      const status = err.message === 'Request body too large' ? 413 : 500;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  const keyMatch = path.match(/^\/admin\/keys\/([^/]+)$/);
  if (keyMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(keyMatch[1]);
    const permanent = url.searchParams.get('permanent') === 'true';
    const ok = permanent ? deleteKey(id) : revokeKey(id);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok }));
    return;
  }

  const tenantMatch = path.match(/^\/admin\/tenants\/([^/]+)$/);
  if (tenantMatch && req.method === 'DELETE') {
    const tid = decodeURIComponent(tenantMatch[1]);
    try {
      await destroyTenant(tid);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  const purgeMatch = path.match(/^\/admin\/tenants\/([^/]+)\/purge$/);
  if (purgeMatch && req.method === 'DELETE') {
    const tid = decodeURIComponent(purgeMatch[1]);
    try {
      await purgeTenant(tid);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  if (path === '/admin/vpn/slots' && req.method === 'GET') {
    try {
      const slots = await listSlotsWithTenants();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(slots));
      return;
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
  }

  const vpnReconnectMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)\/reconnect$/);
  if (vpnReconnectMatch && req.method === 'POST') {
    const slotId = parseInt(vpnReconnectMatch[1]);
    try {
      await reconnectSlot(slotId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  const vpnSwitchMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)\/switch$/);
  if (vpnSwitchMatch && req.method === 'POST') {
    const slotId = parseInt(vpnSwitchMatch[1]);
    const vpnConfig = url.searchParams.get('config');
    if (!vpnConfig) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing config parameter' }));
      return;
    }
    const tid = findTenantBySlot(slotId);
    if (!tid) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No tenant found for this slot' }));
      return;
    }
    try {
      await reconfigSlot(tid, vpnConfig);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, config: vpnConfig }));
      return;
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  const vpnDeleteMatch = path.match(/^\/admin\/vpn\/slots\/(\d+)$/);
  if (vpnDeleteMatch && req.method === 'DELETE') {
    const slotId = parseInt(vpnDeleteMatch[1]);
    try {
      const tid = findTenantBySlot(slotId);
      if (tid) {
        await releaseSlot(tid);
      } else {
        await new Promise<void>((resolve, reject) => {
          const vpnReq = http.request(`http://127.0.0.1:${config.vpnApiPort}/slots/${slotId}`, { method: 'DELETE' }, (vpnRes) => {
            let body = '';
            vpnRes.on('data', (d: Buffer) => body += d);
            vpnRes.on('end', () => vpnRes.statusCode! < 400 ? resolve() : reject(new Error(body)));
          });
          vpnReq.on('error', reject);
          vpnReq.end();
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    } catch (err: any) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  if (path === '/admin/vpn/configs' && req.method === 'GET') {
    try {
      const configs = await listVpnConfigs();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(configs));
      return;
    } catch {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }
  }

  if (path === '/admin/scraper/cache' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getCacheStats()));
    return;
  }

  if (path === '/admin/scraper/cache' && req.method === 'DELETE') {
    const count = clearCache();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ cleared: count }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}
