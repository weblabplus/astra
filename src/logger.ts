import { env } from './config/env';

type Level = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = ORDER[(env.logLevel as Level) in ORDER ? (env.logLevel as Level) : 'info'];

function write(level: Level, message: string, meta?: unknown): void {
  if (ORDER[level] < threshold) return;
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${message}`;
  const target = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (meta === undefined) target(line);
  else target(line, meta);
}

export const logger = {
  debug: (message: string, meta?: unknown) => write('debug', message, meta),
  info: (message: string, meta?: unknown) => write('info', message, meta),
  warn: (message: string, meta?: unknown) => write('warn', message, meta),
  error: (message: string, meta?: unknown) => write('error', message, meta),
};

/** Κόβει ευαίσθητα/μεγάλα payloads για logs. */
export function truncate(value: string, max = 400): string {
  const clean = value.replace(/[\x00-\x1f]/g, (c) => {
    switch (c) {
      case '\r':
        return '\\r';
      case '\n':
        return '\\n';
      default:
        return `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`;
    }
  });
  return clean.length <= max ? clean : `${clean.slice(0, max)}… (${clean.length} chars)`;
}
