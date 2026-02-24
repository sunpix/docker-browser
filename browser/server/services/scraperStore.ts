/**
 * Scraper Store
 * SQLite-based persistence for scraper definitions, strategy history, runs, and LLM cache.
 */

import Database from 'better-sqlite3';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { Scraper, ScraperStatus } from './types.js';

const log = createLogger('ScraperStore');

let db: Database.Database | null = null;

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

export function initScraperStore(): void {
  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS scrapers (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      prompt TEXT NOT NULL,
      strategy_id TEXT,
      strategy TEXT,
      validate_fn TEXT,
      output_schema TEXT,
      schema_hash TEXT,
      analysis TEXT,
      config TEXT DEFAULT '{}',
      agent_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'generating',
      heal_count INTEGER DEFAULT 0,
      consecutive_heal_failures INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_run_at INTEGER,
      last_success_at INTEGER,
      UNIQUE(tenant_id, schema_hash)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS strategy_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scraper_id TEXT NOT NULL,
      strategy_id TEXT NOT NULL,
      strategy TEXT NOT NULL,
      validate_fn TEXT,
      agent_task_id TEXT,
      reason TEXT,
      created_at INTEGER NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS scraper_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scraper_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      status TEXT NOT NULL,
      item_count INTEGER,
      output TEXT,
      error TEXT,
      validation_issues TEXT,
      duration_ms INTEGER,
      llm_calls INTEGER DEFAULT 0,
      cache_hits INTEGER DEFAULT 0,
      llm_cost_usd REAL DEFAULT 0,
      healed INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cache_key TEXT UNIQUE NOT NULL,
      content_preview TEXT,
      schema_preview TEXT,
      response TEXT NOT NULL,
      model TEXT NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      hit_count INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_hit_at INTEGER
    )
  `);

  db.exec(`CREATE INDEX IF NOT EXISTS idx_scraper_runs_scraper ON scraper_runs(scraper_id, created_at DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_scrapers_tenant ON scrapers(tenant_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_llm_cache_key ON llm_cache(cache_key)`);

  // Mark any stale 'generating' or 'healing' scrapers as 'broken' (container restart recovery)
  const stale = db.prepare(
    "UPDATE scrapers SET status = 'broken', updated_at = ? WHERE status IN ('generating', 'healing')"
  ).run(Date.now());
  if (stale.changes > 0) {
    log.info(`Marked ${stale.changes} stale generating/healing scraper(s) as broken`);
  }

  const count = (db.prepare('SELECT COUNT(*) as n FROM scrapers').get() as { n: number }).n;
  log.info(`Initialized (${count} scraper(s) in store)`);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getDb(): Database.Database {
  if (!db) throw new Error('ScraperStore not initialized — call initScraperStore() first');
  return db;
}

function jsonStringify(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return JSON.stringify(value);
}

function jsonParse<T>(value: string | null | undefined): T | null {
  if (value === undefined || value === null) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function rowToScraper(row: any): Scraper {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    url: row.url,
    prompt: row.prompt,
    strategyId: row.strategy_id ?? null,
    strategy: row.strategy ?? null,
    validateFn: row.validate_fn ?? null,
    outputSchema: jsonParse<Record<string, unknown>>(row.output_schema),
    schemaHash: row.schema_hash ?? null,
    analysis: row.analysis ?? null,
    config: jsonParse<Record<string, unknown>>(row.config) ?? {},
    agentTaskId: row.agent_task_id ?? null,
    status: row.status as ScraperStatus,
    healCount: row.heal_count ?? 0,
    consecutiveHealFailures: row.consecutive_heal_failures ?? 0,
    lastHealAt: null,
    lastRunAt: row.last_run_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Scrapers — CRUD
// ---------------------------------------------------------------------------

export function createScraper(scraper: {
  id: string;
  tenantId: string;
  name: string;
  url: string;
  prompt: string;
  schemaHash: string;
  outputSchema?: object;
  config?: object;
  agentTaskId?: string;
}): void {
  const now = Date.now();
  getDb().prepare(`
    INSERT INTO scrapers (id, tenant_id, name, url, prompt, schema_hash, output_schema, config, agent_task_id, status, heal_count, consecutive_heal_failures, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'generating', 0, 0, ?, ?)
  `).run(
    scraper.id,
    scraper.tenantId,
    scraper.name,
    scraper.url,
    scraper.prompt,
    scraper.schemaHash,
    jsonStringify(scraper.outputSchema),
    jsonStringify(scraper.config ?? {}),
    scraper.agentTaskId ?? null,
    now,
    now,
  );
}

export function getScraper(id: string): Scraper | null {
  const row = getDb().prepare('SELECT * FROM scrapers WHERE id = ?').get(id) as any;
  if (!row) return null;
  return rowToScraper(row);
}

export function getScraperByHash(tenantId: string, schemaHash: string): Scraper | null {
  const row = getDb().prepare(
    'SELECT * FROM scrapers WHERE tenant_id = ? AND schema_hash = ?'
  ).get(tenantId, schemaHash) as any;
  if (!row) return null;
  return rowToScraper(row);
}

export function listScrapers(tenantId: string): Scraper[] {
  const rows = getDb().prepare(
    'SELECT * FROM scrapers WHERE tenant_id = ? ORDER BY created_at DESC'
  ).all(tenantId) as any[];
  return rows.map(rowToScraper);
}

export function updateScraper(id: string, updates: Partial<{
  name: string;
  strategyId: string;
  strategy: string;
  validateFn: string;
  outputSchema: object;
  analysis: object;
  config: object;
  agentTaskId: string;
  status: string;
  healCount: number;
  consecutiveHealFailures: number;
  lastRunAt: number;
  lastSuccessAt: number;
}>): void {
  const setClauses: string[] = [];
  const params: unknown[] = [];

  const fieldMap: Record<string, string> = {
    name: 'name',
    strategyId: 'strategy_id',
    strategy: 'strategy',
    validateFn: 'validate_fn',
    agentTaskId: 'agent_task_id',
    status: 'status',
    healCount: 'heal_count',
    consecutiveHealFailures: 'consecutive_heal_failures',
    lastRunAt: 'last_run_at',
    lastSuccessAt: 'last_success_at',
  };

  const jsonFields: Record<string, string> = {
    outputSchema: 'output_schema',
    analysis: 'analysis',
    config: 'config',
  };

  for (const [key, col] of Object.entries(fieldMap)) {
    if (key in updates) {
      setClauses.push(`${col} = ?`);
      params.push((updates as any)[key]);
    }
  }

  for (const [key, col] of Object.entries(jsonFields)) {
    if (key in updates) {
      setClauses.push(`${col} = ?`);
      params.push(jsonStringify((updates as any)[key]));
    }
  }

  if (setClauses.length === 0) return;

  // Always bump updated_at
  setClauses.push('updated_at = ?');
  params.push(Date.now());

  params.push(id);

  getDb().prepare(`UPDATE scrapers SET ${setClauses.join(', ')} WHERE id = ?`).run(...params);
}

export function deleteScraper(id: string): boolean {
  const result = getDb().prepare('DELETE FROM scrapers WHERE id = ?').run(id);
  return result.changes > 0;
}

// ---------------------------------------------------------------------------
// Strategy History
// ---------------------------------------------------------------------------

export function saveStrategy(entry: {
  scraperId: string;
  strategyId: string;
  strategy: string;
  validateFn?: string;
  agentTaskId?: string;
  reason: string;
}): void {
  getDb().prepare(`
    INSERT INTO strategy_history (scraper_id, strategy_id, strategy, validate_fn, agent_task_id, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.scraperId,
    entry.strategyId,
    entry.strategy,
    entry.validateFn ?? null,
    entry.agentTaskId ?? null,
    entry.reason,
    Date.now(),
  );
}

export function listStrategies(scraperId: string): Array<{
  id: number;
  strategyId: string;
  strategy: string;
  validateFn: string | null;
  agentTaskId: string | null;
  reason: string;
  createdAt: number;
}> {
  const rows = getDb().prepare(
    'SELECT * FROM strategy_history WHERE scraper_id = ? ORDER BY created_at DESC'
  ).all(scraperId) as any[];

  return rows.map(row => ({
    id: row.id,
    strategyId: row.strategy_id,
    strategy: row.strategy,
    validateFn: row.validate_fn ?? null,
    agentTaskId: row.agent_task_id ?? null,
    reason: row.reason,
    createdAt: row.created_at,
  }));
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

export function saveRun(run: {
  scraperId: string;
  tenantId: string;
  status: string;
  itemCount?: number;
  output?: unknown;
  error?: string;
  validationIssues?: string[];
  durationMs: number;
  llmCalls?: number;
  cacheHits?: number;
  llmCostUsd?: number;
  healed?: boolean;
}): number {
  const result = getDb().prepare(`
    INSERT INTO scraper_runs (scraper_id, tenant_id, status, item_count, output, error, validation_issues, duration_ms, llm_calls, cache_hits, llm_cost_usd, healed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    run.scraperId,
    run.tenantId,
    run.status,
    run.itemCount ?? null,
    jsonStringify(run.output),
    run.error ?? null,
    jsonStringify(run.validationIssues),
    run.durationMs,
    run.llmCalls ?? 0,
    run.cacheHits ?? 0,
    run.llmCostUsd ?? 0,
    run.healed ? 1 : 0,
    Date.now(),
  );

  return Number(result.lastInsertRowid);
}

export function listRuns(scraperId: string, limit = 20): Array<{
  id: number;
  scraperId: string;
  tenantId: string;
  status: string;
  itemCount: number | null;
  output: unknown;
  error: string | null;
  validationIssues: string[] | null;
  durationMs: number;
  llmCalls: number;
  cacheHits: number;
  llmCostUsd: number;
  healed: boolean;
  createdAt: number;
}> {
  const rows = getDb().prepare(
    'SELECT * FROM scraper_runs WHERE scraper_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(scraperId, limit) as any[];

  return rows.map(row => ({
    id: row.id,
    scraperId: row.scraper_id,
    tenantId: row.tenant_id,
    status: row.status,
    itemCount: row.item_count ?? null,
    output: jsonParse(row.output),
    error: row.error ?? null,
    validationIssues: jsonParse<string[]>(row.validation_issues),
    durationMs: row.duration_ms,
    llmCalls: row.llm_calls ?? 0,
    cacheHits: row.cache_hits ?? 0,
    llmCostUsd: row.llm_cost_usd ?? 0,
    healed: row.healed === 1,
    createdAt: row.created_at,
  }));
}

export function getLastSuccessfulRun(scraperId: string): { itemCount: number; output: unknown; createdAt: number } | null {
  const row = getDb().prepare(
    "SELECT item_count, output, created_at FROM scraper_runs WHERE scraper_id = ? AND status = 'success' ORDER BY created_at DESC LIMIT 1"
  ).get(scraperId) as any;

  if (!row) return null;
  return {
    itemCount: row.item_count ?? 0,
    output: jsonParse(row.output),
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// LLM Cache
// ---------------------------------------------------------------------------

export function getCachedResponse(cacheKey: string): unknown | null {
  const row = getDb().prepare(
    'SELECT id, response FROM llm_cache WHERE cache_key = ?'
  ).get(cacheKey) as any;

  if (!row) return null;

  // Increment hit_count and update last_hit_at
  getDb().prepare(
    'UPDATE llm_cache SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?'
  ).run(Date.now(), row.id);

  return jsonParse(row.response);
}

export function setCachedResponse(cacheKey: string, response: unknown, meta: {
  contentPreview: string;
  schemaPreview: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}): void {
  getDb().prepare(`
    INSERT INTO llm_cache (cache_key, content_preview, schema_preview, response, model, input_tokens, output_tokens, hit_count, created_at, last_hit_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)
    ON CONFLICT(cache_key) DO UPDATE SET
      response = excluded.response,
      model = excluded.model,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      content_preview = excluded.content_preview,
      schema_preview = excluded.schema_preview
  `).run(
    cacheKey,
    meta.contentPreview,
    meta.schemaPreview,
    jsonStringify(response),
    meta.model,
    meta.inputTokens,
    meta.outputTokens,
    Date.now(),
  );
}

export function getCacheStats(): {
  totalEntries: number;
  totalHits: number;
  totalInputTokens: number;
  totalOutputTokens: number;
} {
  const row = getDb().prepare(`
    SELECT
      COUNT(*) as total_entries,
      COALESCE(SUM(hit_count), 0) as total_hits,
      COALESCE(SUM(input_tokens), 0) as total_input_tokens,
      COALESCE(SUM(output_tokens), 0) as total_output_tokens
    FROM llm_cache
  `).get() as any;

  return {
    totalEntries: row.total_entries,
    totalHits: row.total_hits,
    totalInputTokens: row.total_input_tokens,
    totalOutputTokens: row.total_output_tokens,
  };
}

export function clearCache(): number {
  const result = getDb().prepare('DELETE FROM llm_cache').run();
  return result.changes;
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

export function deleteScraperCascade(id: string): void {
  const d = getDb();
  d.prepare('DELETE FROM strategy_history WHERE scraper_id = ?').run(id);
  d.prepare('DELETE FROM scraper_runs WHERE scraper_id = ?').run(id);
  d.prepare('DELETE FROM scrapers WHERE id = ?').run(id);
}

export function deleteAllScrapers(tenantId: string): number {
  const d = getDb();
  const scraperIds = d.prepare(
    'SELECT id FROM scrapers WHERE tenant_id = ?'
  ).all(tenantId) as { id: string }[];

  if (scraperIds.length > 0) {
    const placeholders = scraperIds.map(() => '?').join(',');
    const ids = scraperIds.map(r => r.id);
    d.prepare(`DELETE FROM strategy_history WHERE scraper_id IN (${placeholders})`).run(...ids);
    d.prepare(`DELETE FROM scraper_runs WHERE scraper_id IN (${placeholders})`).run(...ids);
  }

  const result = d.prepare('DELETE FROM scrapers WHERE tenant_id = ?').run(tenantId);
  return result.changes;
}
