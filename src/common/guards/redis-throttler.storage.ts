import { Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../../infra/redis/redis.service.js';

export interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

interface FallbackEntry {
  hits: number;
  expiresAt: number;
  blockedUntil: number;
}

const MAX_FALLBACK_KEYS = 5000;

/**
 * Armazenamento distribuído de Rate Limiting (Throttler) em Redis com fallback seguro em memória.
 * Permite escalar a API em múltiplas réplicas mantendo contadores sincronizados,
 * com auto-reparo de TTL (evita chaves órfãs) e suporte completo a blockDuration.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallbackStore = new Map<string, FallbackEntry>();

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
      // 1. Verifica se o tracker está em bloqueio ativo distribuído no Redis
      if (blockSeconds > 0) {
        const blockPttl = await this.redisService.pttl(blockKey);
        if (blockPttl > 0) {
          const remainingBlockSec = Math.max(1, Math.ceil(blockPttl / 1000));
          return {
            totalHits: limit + 1,
            timeToExpire: remainingBlockSec,
            isBlocked: true,
            timeToBlockExpire: remainingBlockSec,
          };
        }
      }

      // 2. Incremento atómico no Redis com auto-reparo de TTL se a chave estiver sem expiração
      const totalHits = await this.redisService.incr(redisKey);
      let remainingPttl = await this.redisService.pttl(redisKey);
      if (totalHits === 1 || remainingPttl < 0) {
        await this.redisService.expire(redisKey, ttlSeconds);
        remainingPttl = ttlSeconds * 1000;
      }

      const timeToExpire = Math.max(1, Math.ceil(remainingPttl / 1000));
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
      return this.incrementFallback(redisKey, ttl, limit, blockDuration);
    }
  }

  private incrementFallback(
    key: string,
    ttlMs: number,
    limit: number,
    blockDurationMs: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();

    // Limpeza limitada para evitar crescimento ilimitado de memória durante indisponibilidade do Redis
    if (this.fallbackStore.size >= MAX_FALLBACK_KEYS) {
      for (const [k, entry] of this.fallbackStore.entries()) {
        if (entry.expiresAt <= now && entry.blockedUntil <= now) {
          this.fallbackStore.delete(k);
        }
      }
      if (this.fallbackStore.size >= MAX_FALLBACK_KEYS) {
        const oldestKey = this.fallbackStore.keys().next().value;
        if (oldestKey) this.fallbackStore.delete(oldestKey);
      }
    }

    const existing = this.fallbackStore.get(key);

    if (existing && existing.blockedUntil > now) {
      const remainingBlockSec = Math.max(1, Math.ceil((existing.blockedUntil - now) / 1000));
      return {
        totalHits: limit + 1,
        timeToExpire: remainingBlockSec,
        isBlocked: true,
        timeToBlockExpire: remainingBlockSec,
      };
    }

    if (!existing || existing.expiresAt <= now) {
      this.fallbackStore.set(key, {
        hits: 1,
        expiresAt: now + ttlMs,
        blockedUntil: 0,
      });
      return {
        totalHits: 1,
        timeToExpire: Math.max(1, Math.ceil(ttlMs / 1000)),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }

    existing.hits += 1;
    let isBlocked = false;
    let timeToBlockExpire = 0;

    if (existing.hits > limit && blockDurationMs > 0) {
      existing.blockedUntil = now + blockDurationMs;
      isBlocked = true;
      timeToBlockExpire = Math.max(1, Math.ceil(blockDurationMs / 1000));
    }

    return {
      totalHits: existing.hits,
      timeToExpire: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
      isBlocked,
      timeToBlockExpire,
    };
  }
}
