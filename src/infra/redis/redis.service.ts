import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../../config/env.config.js';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;

  constructor() {
    this.client = new Redis(env.REDIS_URL, {
      connectTimeout: 4000,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 250, 5000),
      lazyConnect: true,
    });

    this.client.on('connect', () => {
      this.logger.log('Redis connected successfully (Redis 7 Cache & BullMQ).');
    });

    this.client.on('error', (err) => {
      this.logger.error('Redis error occurred:', err);
    });

    this.client.on('reconnecting', () => {
      this.logger.warn('Reconnecting to Redis...');
    });
  }

  async onModuleInit() {
    // Não bloqueia o bootstrap HTTP caso o Redis esteja temporariamente indisponível
    void this.client.connect().catch((error) => {
      this.logger.error('Failed to initialize Redis connection:', error);
    });
  }

  async onModuleDestroy() {
    try {
      await this.client.quit();
      this.logger.log('Redis client gracefully closed.');
    } catch (error) {
      this.logger.error('Error during Redis disconnection:', error);
    }
  }

  getClient(): Redis {
    return this.client;
  }

  async get<T = string>(key: string): Promise<T | null> {
    const data = await this.client.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data) as T;
    } catch {
      return data as unknown as T;
    }
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    if (ttlSeconds && ttlSeconds > 0) {
      await this.client.set(key, serialized, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, serialized);
    }
  }

  /**
   * Cache-Aside helper: devolve valor em cache ou executa loader e persiste no Redis com TTL
   */
  async getOrSet<T>(
    key: string,
    loader: () => Promise<T>,
    ttlSeconds: number = env.CACHE_DEFAULT_TTL,
  ): Promise<T> {
    try {
      const cached = await this.get<T>(key);
      if (cached !== null) {
        return cached;
      }
    } catch (error) {
      this.logger.warn(
        `[CACHE_READ_FALLBACK] Falha ao ler cache "${key}", recorrendo à origem: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const freshValue = await loader();

    try {
      await this.set(key, freshValue, ttlSeconds);
    } catch (error) {
      this.logger.warn(
        `[CACHE_WRITE_WARN] Falha ao gravar cache "${key}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    return freshValue;
  }

  async del(key: string): Promise<number> {
    return this.client.del(key);
  }

  /**
   * Invalidação de cache por padrão usando SCAN (não bloqueante em produção)
   */
  async delByPattern(pattern: string): Promise<number> {
    let cursor = '0';
    let deleted = 0;

    do {
      const [nextCursor, keys] = await this.client.scan(
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        100,
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        deleted += await this.client.del(...keys);
      }
    } while (cursor !== '0');

    return deleted;
  }

  async incr(key: string): Promise<number> {
    return this.client.incr(key);
  }

  async expire(key: string, ttlSeconds: number): Promise<number> {
    return this.client.expire(key, ttlSeconds);
  }

  async pttl(key: string): Promise<number> {
    return this.client.pttl(key);
  }

  async exists(key: string): Promise<boolean> {
    const result = await this.client.exists(key);
    return result === 1;
  }

  async isHealthy(): Promise<boolean> {
    if (this.client.status !== 'ready') {
      return false;
    }
    try {
      const response = await Promise.race([
        this.client.ping(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Redis ping timeout')), 2000),
        ),
      ]);
      return response === 'PONG';
    } catch (error) {
      this.logger.error('Redis health check ping failed:', error);
      return false;
    }
  }

  async pingWithLatency(): Promise<{ healthy: boolean; latencyMs: number }> {
    const start = Date.now();
    const healthy = await this.isHealthy();
    return {
      healthy,
      latencyMs: Date.now() - start,
    };
  }
}
