import type { ChildProcess } from 'child_process';
import type { BrowserContext, Browser, Page } from 'playwright-core';
import type { IncomingMessage, ServerResponse } from 'http';

// --- Tenant Browser ---

export interface BrowserHandle {
  process: ChildProcess;
  cdpPort: number;
  display: number;
  onExit: (cb: (code: number | null, signal: string | null) => void) => void;
  stop: () => void;
}

export interface VpnSlotInfo {
  slotId: number;
  config: string;
  socksProxy: string;
}

export interface TenantSlot {
  tenantId: string;
  display: number;
  vncPort: number;
  cdpPort: number;
  userDataDir: string;
  vncPassword: string;
  xvfbProcess: ChildProcess | null;
  openboxProcess: ChildProcess | null;
  vncProcess: ChildProcess | null;
  autocutselProcs: ChildProcess[] | null;
  browserHandle: BrowserHandle | null;
  vpnSlot: VpnSlotInfo | null;
  vpnConfig: string | null;
  lastAccess: number;
  starting: boolean;
  stopped: boolean;
}

export interface TenantHealthInfo {
  tenantId: string;
  display: number;
  cdpPort: number;
  vncPort: number;
  running: boolean;
  starting: boolean;
  lastAccess: number;
  idleMinutes: number;
  vpn: { config: string; socksProxy: string } | null;
}

// --- Key Store ---

export interface KeyCreateResult {
  id: string;
  key: string;
  label: string;
  created_at: number;
}

export interface KeyListItem {
  id: string;
  key: string;
  label: string;
  keyPrefix: string;
  created_at: number;
  active: boolean;
}

export interface KeyResolution {
  valid: boolean;
  tenantId: string | null;
}

export interface KeyInfo {
  label: string;
  keyPrefix: string;
}

// --- Session Manager ---

export interface SessionEntry {
  id: string;
  tenantId: string;
  browserContextId: string | null;
  context: BrowserContext;
  createdAt: number;
  lastAccess: number;
  lastSaved: number;
}

export interface SessionListItem {
  id: string;
  pageCount: number;
  pages: Array<{ url: string; title: string }>;
  createdAt: number;
  lastAccess: number;
}

// --- Rate Limiter ---

export interface RateLimitOpts {
  windowMs: number;
  max: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

// --- Script Runner ---

export interface ScriptResult {
  output: string[];
  error: string | null;
  duration: number;
  llmCalls?: number;
  cacheHits?: number;
  llmTokens?: { input: number; output: number };
}

// --- Content Extractor ---

export interface ContentOptions {
  scope?: string;
  format?: string;
  element?: string;
}

export interface SnapshotOptions {
  rootSelector?: string;
  mode?: 'viewport' | 'full' | 'interactive';
  maxChars?: number;
}

export interface EnrichedSnapshotResult {
  snapshot: string;
  refMap: Map<string, {
    role: string;
    name: string;
    value: string;
    nodeId: string;
    backendDOMNodeId: number;
    bounds?: { x: number; y: number; width: number; height: number };
  }>;
  meta: {
    snapshotVersion: number;
    url: string;
    title: string;
    viewport: { width: number; height: number };
    scroll: { x: number; y: number };
    totalElements: number;
    renderedElements: number;
    truncated: boolean;
    mode: 'viewport' | 'full' | 'interactive';
  };
}

// --- Route Handling ---

export interface RouteContext {
  url: URL;
  tenantId: string;
}

export type RouteHandler = (req: IncomingMessage, res: ServerResponse, ctx: RouteContext) => Promise<void>;

// --- Health ---

export interface HealthInfo {
  name: string;
  version: string;
  status: string;
  browserRunning: boolean;
  activeTenants: number;
  tenants: TenantHealthInfo[];
  activeConnections: number;
  uptime: number;
}

// --- Agent ---

export type AgentTaskStatus = 'running' | 'completed' | 'failed' | 'aborted';

export interface AgentTask {
  taskId: string;
  tenantId: string;
  sessionId: string;
  instruction: string;
  status: AgentTaskStatus;
  result: string | null;
  error: string | null;
  stepCount: number;
  model: string;
  createdAt: number;
  completedAt: number | null;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number;
}

export interface AgentStepEvent {
  stepNumber: number;
  isThought?: boolean;
  thinking: string | null;
  tools: Array<{ name: string; args: Record<string, unknown> }>;
  results: Array<{ name: string; success: boolean; summary: string }>;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cost: number; totalCost: number };
}

export interface AgentEvent {
  type: 'started' | 'action' | 'error' | 'result' | 'done';
  taskId: string;
  data: Record<string, unknown>;
}

// --- Scraper ---

export type ScraperStatus = 'active' | 'generating' | 'healing' | 'broken' | 'disabled';

export interface Scraper {
  id: string;
  tenantId: string;
  name: string;
  url: string;
  prompt: string;
  strategyId: string | null;
  strategy: string | null;
  validateFn: string | null;
  outputSchema: Record<string, unknown> | null;
  schemaHash: string | null;
  analysis: string | null;
  config: Record<string, unknown>;
  agentTaskId: string | null;
  status: ScraperStatus;
  healCount: number;
  consecutiveHealFailures: number;
  lastHealAt: number | null;
  lastRunAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ScraperRun {
  id: string;
  scraperId: string;
  tenantId: string;
  strategyId: string;
  status: 'success' | 'failed' | 'validation_failed' | 'timeout';
  data: unknown;
  error: string | null;
  validationErrors: string[] | null;
  duration: number;
  llmCalls: number;
  cacheHits: number;
  llmTokens: { input: number; output: number };
  createdAt: number;
}

export interface ScraperStrategy {
  id: string;
  scraperId: string;
  code: string;
  validateFn: string | null;
  analysis: string | null;
  version: number;
  createdAt: number;
}

// --- VPN Switch Result ---

export interface VpnSwitchResult {
  changed: boolean;
  hotSwap?: boolean;
  vpn: string | null;
  socksProxy: string | null;
}
