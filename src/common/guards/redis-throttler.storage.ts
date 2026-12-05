import { Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../../infra/redis/redis.service.js';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/**
 * Armazenamento distribuído de Rate Limiting (Throttler) em Redis com fallback seguro em memória.
 * Permite escalar a API em múltiplas réplicas mantendo contadores sincronizados.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallbackStore = new Map<string, { hits: number; expiresAt: number }>();

  constructor(private readonly redisService: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const redisKey = `throttle:${throttlerName}:${key}`;
    const blockKey = `throttle:block:${throttlerName}:${key}`;
    const ttlSeconds = Math.max(1, Math.ceil(ttl / 1000));
    const blockSeconds = blockDuration > 0 ? Math.ceil(blockDuration / 1000) : 0;

    try {
      // Verifica se a chave está em bloqueio ativo
      if (blockSeconds > 0) {
        const blockPttl = await this.redisService.pttl(blockKey);
        if (blockPttl > 0) {
          return {
            totalHits: limit + 1,
            timeToExpire: Math.ceil(blockPttl / 1000),
            isBlocked: true,
            timeToBlockExpire: Math.ceil(blockPttl / 1000),
          };
        }
      }

      const totalHits = await this.redisService.incr(redisKey);
      if (totalHits === 1) {
        await this.redisService.expire(redisKey, ttlSeconds);
      }

      const remainingPttl = await this.redisService.pttl(redisKey);
      const timeToExpire =
        remainingPttl > 0 ? Math.ceil(remainingPttl / 1000) : ttlSeconds;

      let isBlocked = false;
      let timeToBlockExpire = 0;

      if (totalHits > limit && blockSeconds > 0) {
        await this.redisService.set(blockKey, '1', blockSeconds);
        isBlocked = true;
        timeToBlockExpire = blockSeconds;
      }

      return {
        totalHits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire,
      };
    } catch (error) {
      this.logger.warn(
        `[THROTTLE_REDIS_FALLBACK] Redis indisponível para rate limit; usando fallback local: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.incrementFallback(redisKey, ttl, limit);
    }
  }

  private incrementFallback(
    key: string,
    ttlMs: number,
    _limit: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    const existing = this.fallbackStore.get(key);

    if (!existing || existing.expiresAt <= now) {
      this.fallbackStore.set(key, { hits: 1, expiresAt: now + ttlMs });
      return {
        totalHits: 1,
        timeToExpire: Math.ceil(ttlMs / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }

    existing.hits += 1;
    return {
      totalHits: existing.hits,
      timeToExpire: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
      isBlocked: false,
      timeToBlockExpire: 0,
    };
  }
}
