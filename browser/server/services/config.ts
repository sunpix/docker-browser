/**
 * Centralized Configuration
 * Single source of truth for all environment variables and hardcoded constants.
 */

interface RateLimitConfig {
  windowMs: number;
  max: number;
}

interface Config {
  apiPort: number;
  apiUrl: string;
  adminKey: string | undefined;
  tenantTtlMinutes: number;
  sessionTtlMinutes: number;
  persistTtlDays: number;
  screenWidth: number;
  screenHeight: number;
  vpnApiPort: number;
  dbPath: string;
  tenantDataBase: string;
  baseDisplay: number;
  baseVncPort: number;
  baseCdpPort: number;
  vpnSettleDelayMs: number;
  browserRestartDelayMs: number;
  maxBodySize: number;
  timezone: string;
  openaiApiKey: string | undefined;
  aiModel: string;
  agentEnabled: boolean;
  agentModel: string;
  agentMaxSteps: number;
  agentTimeoutMs: number;
  anthropicApiKey: string | undefined;
  scraperEnabled: boolean;
  scraperModel: string;
  scraperExtractModel: string;
  scraperMaxPages: number;
  scraperTimeoutMs: number;
  scraperHealCooldown: number;
  scraperMaxHeals: number;
  scraperMaxConcurrent: number;
  rateLimits: Record<string, RateLimitConfig>;
}

const apiPort = parseInt(process.env.API_PORT || '') || 3000;

export const config: Config = Object.freeze({
  apiPort,
  apiUrl: process.env.API_URL || `http://localhost:${apiPort}`,
  adminKey: process.env.ADMIN_KEY,
  tenantTtlMinutes: parseInt(process.env.TENANT_TTL_MINUTES || '') || 60,
  sessionTtlMinutes: parseInt(process.env.SESSION_TTL_MINUTES || '') || 30,
  persistTtlDays: parseInt(process.env.PERSIST_TTL_DAYS || '') || 7,
  screenWidth: parseInt(process.env.SCREEN_WIDTH || '') || 1920,
  screenHeight: parseInt(process.env.SCREEN_HEIGHT || '') || 1080,
  vpnApiPort: parseInt(process.env.VPN_API_PORT || '') || 9980,
  dbPath: '/home/user/.config/frontbrowser/keys.db',
  tenantDataBase: '/home/user/.config/tenants',
  baseDisplay: 100,
  baseVncPort: 5901,
  baseCdpPort: 9223,
  vpnSettleDelayMs: 2000,
  browserRestartDelayMs: 2000,
  maxBodySize: 1024 * 1024,
  timezone: process.env.TZ || 'Europe/Amsterdam',
  openaiApiKey: process.env.OPENAI_API_KEY,
  aiModel: process.env.AI_MODEL || 'gpt-4o-mini',
  agentEnabled: process.env.AGENT_ENABLED !== 'false',
  agentModel: process.env.AGENT_MODEL || 'gpt-5.2',
  agentMaxSteps: parseInt(process.env.AGENT_MAX_STEPS || '') || 25,
  agentTimeoutMs: parseInt(process.env.AGENT_TIMEOUT_MS || '') || 300000,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  scraperEnabled: process.env.SCRAPER_ENABLED !== 'false',
  scraperModel: process.env.SCRAPER_MODEL || process.env.AGENT_MODEL || 'gpt-5.2',
  scraperExtractModel: process.env.SCRAPER_EXTRACT_MODEL || 'gpt-5-nano',
  scraperMaxPages: parseInt(process.env.SCRAPER_MAX_PAGES || '') || 5,
  scraperTimeoutMs: parseInt(process.env.SCRAPER_TIMEOUT || '') || 300000,
  scraperHealCooldown: parseInt(process.env.SCRAPER_HEAL_COOLDOWN || '') || 60,
  scraperMaxHeals: parseInt(process.env.SCRAPER_MAX_HEALS || '') || 10,
  scraperMaxConcurrent: parseInt(process.env.SCRAPER_MAX_CONCURRENT || '') || 3,
  rateLimits: {
    admin: { windowMs: 60000, max: 30 },
    run: { windowMs: 60000, max: 20 },
    vpnSwitch: { windowMs: 60000, max: 5 },
    aiGenerate: { windowMs: 60000, max: 10 },
    agentRun:   { windowMs: 60000, max: 5 },
  },
});
