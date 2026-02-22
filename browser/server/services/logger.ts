/**
 * Simple Logger
 * Structured logging with level filtering and consistent prefixes.
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug: (...args: unknown[]) => void;
  info:  (...args: unknown[]) => void;
  warn:  (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

const LEVELS: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_LEVEL = LEVELS[(process.env.LOG_LEVEL as LogLevel)] ?? LEVELS.info;

export function createLogger(prefix: string): Logger {
  const tag = `[${prefix}]`;
  return {
    debug: (...args) => { if (LOG_LEVEL <= 0) console.log(tag, ...args); },
    info:  (...args) => { if (LOG_LEVEL <= 1) console.log(tag, ...args); },
    warn:  (...args) => { if (LOG_LEVEL <= 2) console.warn(tag, ...args); },
    error: (...args) => { if (LOG_LEVEL <= 3) console.error(tag, ...args); },
  };
}
