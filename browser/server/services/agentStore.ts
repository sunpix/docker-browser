/**
 * Agent Store
 * SQLite-based persistence for agent task history.
 */

import Database from 'better-sqlite3';
import { config } from './config.js';
import { createLogger } from './logger.js';
import type { AgentTask, AgentTaskStatus } from './types.js';

const log = createLogger('AgentStore');

let db: Database.Database | null = null;

export function initAgentStore(): void {
  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_tasks (
      task_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      instruction TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      result TEXT,
      error TEXT,
      step_count INTEGER DEFAULT 0,
      model TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    )
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_tasks_tenant
    ON agent_tasks(tenant_id, created_at DESC)
  `);

  // Mark any stale running tasks as failed (container restart recovery)
  const stale = db.prepare(
    "UPDATE agent_tasks SET status = 'failed', error = 'Container restarted', completed_at = ? WHERE status = 'running'"
  ).run(Date.now());
  if (stale.changes > 0) {
    log.info(`Marked ${stale.changes} stale running task(s) as failed`);
  }

  const count = (db.prepare('SELECT COUNT(*) as n FROM agent_tasks').get() as { n: number }).n;
  log.info(`Initialized (${count} task(s) in history)`);
}

export function saveTask(task: AgentTask): void {
  db!.prepare(`
    INSERT INTO agent_tasks (task_id, tenant_id, session_id, instruction, status, result, error, step_count, model, created_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(task_id) DO UPDATE SET
      status = excluded.status,
      result = excluded.result,
      error = excluded.error,
      step_count = excluded.step_count,
      completed_at = excluded.completed_at
  `).run(
    task.taskId, task.tenantId, task.sessionId, task.instruction,
    task.status, task.result, task.error, task.stepCount,
    task.model, task.createdAt, task.completedAt,
  );
}

export function loadTask(taskId: string): AgentTask | null {
  const row = db!.prepare('SELECT * FROM agent_tasks WHERE task_id = ?').get(taskId) as any;
  if (!row) return null;
  return {
    taskId: row.task_id,
    tenantId: row.tenant_id,
    sessionId: row.session_id,
    instruction: row.instruction,
    status: row.status as AgentTaskStatus,
    result: row.result,
    error: row.error,
    stepCount: row.step_count,
    model: row.model,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export function completeTask(
  taskId: string,
  status: AgentTaskStatus,
  result: string | null,
  error: string | null,
  stepCount: number,
): void {
  db!.prepare(`
    UPDATE agent_tasks SET status = ?, result = ?, error = ?, step_count = ?, completed_at = ?
    WHERE task_id = ?
  `).run(status, result, error, stepCount, Date.now(), taskId);
}

export function listTasks(
  tenantId: string,
  limit = 20,
  status?: string,
): AgentTask[] {
  let query = 'SELECT * FROM agent_tasks WHERE tenant_id = ?';
  const params: any[] = [tenantId];

  if (status) {
    query += ' AND status = ?';
    params.push(status);
  }

  query += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  return (db!.prepare(query).all(...params) as any[]).map(row => ({
    taskId: row.task_id,
    tenantId: row.tenant_id,
    sessionId: row.session_id,
    instruction: row.instruction,
    status: row.status as AgentTaskStatus,
    result: row.result,
    error: row.error,
    stepCount: row.step_count,
    model: row.model,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }));
}

export function cleanupOldTasks(maxAgeDays = 30): number {
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const result = db!.prepare('DELETE FROM agent_tasks WHERE created_at < ?').run(cutoff);
  return result.changes;
}
