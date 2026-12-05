import { registerAs } from '@nestjs/config';
import { env } from './env.config.js';

export interface ParsedRedisConnection {
  host: string;
  port: number;
  password?: string;
  username?: string;
  db: number;
  tls?: Record<string, unknown>;
}

/**
 * Converte REDIS_URL num objeto de conexão compatível com ioredis e BullMQ
 */
export function parseRedisUrl(redisUrl: string): ParsedRedisConnection {
  const parsed = new URL(redisUrl);
  const dbPath = parsed.pathname.replace(/^\//, '');
  const db = dbPath ? Number(dbPath) || 0 : 0;

  return {
    host: parsed.hostname || '127.0.0.1',
    port: parsed.port ? Number(parsed.port) : 6379,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db,
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
  };
}

export default registerAs('redis', () => ({
  url: env.REDIS_URL,
  keyPrefix: env.REDIS_KEY_PREFIX,
  defaultTtl: env.CACHE_DEFAULT_TTL,
  connection: parseRedisUrl(env.REDIS_URL),
}));
