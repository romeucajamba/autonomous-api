import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { env } from '../../config/env.config.js';

export type FinancialIdempotencyScope =
  | 'payment_create'
  | 'payment_reference'
  | 'wallet_topup_reference'
  | 'wallet_service_payment'
  | 'provider_direct_reference'
  | 'withdrawal_create'
  | 'refund_create';

export interface IdempotencyExecutionOptions {
  idempotencyKey?: string;
  scope: FinancialIdempotencyScope;
  userId: string;
  payload: unknown;
  statusCode?: number;
}

function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(record[k])}`).join(',')}}`;
}

@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {}

  computeRequestHash(payload: unknown): string {
    return crypto
      .createHash('sha256')
      .update(canonicalStringify(payload))
      .digest('hex');
  }

  /**
   * Executa uma operação financeira crítica com garantia forte de idempotência
   * (lock distribuído Redis + registo persistente PostgreSQL com verificação de hash de payload).
   */
  async execute<T>(
    options: IdempotencyExecutionOptions,
    executor: () => Promise<T>,
  ): Promise<T> {
    const rawKey = options.idempotencyKey?.trim();
    if (!rawKey) {
      return executor();
    }

    if (rawKey.length < 8 || rawKey.length > 128) {
      throw new BadRequestException(
        'O cabeçalho Idempotency-Key deve possuir entre 8 e 128 caracteres.',
      );
    }

    if (!this.prisma) {
      return executor();
    }

    const requestHash = this.computeRequestHash(options.payload);
    const ttlHours = Number(
      process.env.IDEMPOTENCY_TTL_HOURS || env.IDEMPOTENCY_TTL_HOURS || 24,
    );
    const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
    const lockKey = `idempotency:lock:${options.scope}:${options.userId}:${rawKey}`;

    // Lock distribuído curto via Redis (previne race condition em cliques duplos simultâneos)
    let acquiredRedisLock = false;
    if (this.redis) {
      try {
        const existingLock = await this.redis.get<string>(lockKey);
        if (existingLock) {
          throw new ConflictException(
            'Operação financeira idêntica já está em processamento para esta Idempotency-Key. Aguarde a conclusão.',
          );
        }
        await this.redis.set(lockKey, '1', 30);
        acquiredRedisLock = true;
      } catch (err) {
        if (err instanceof ConflictException) throw err;
        // Redis indisponível -> segue com constraint única do PostgreSQL
      }
    }

    const releaseLock = async () => {
      if (acquiredRedisLock && this.redis) {
        await this.redis.del(lockKey).catch(() => {});
      }
    };

    try {
      const existing = await this.prisma.financialIdempotencyRecord.findUnique({
        where: {
          scope_userId_idempotencyKey: {
            scope: options.scope,
            userId: options.userId,
            idempotencyKey: rawKey,
          },
        },
      });

      const now = new Date();
      if (existing && existing.expiresAt > now) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Esta Idempotency-Key já foi utilizada com um payload diferente. Gere uma nova chave para uma operação distinta.',
          );
        }

        if (existing.status === 'completed' && existing.responseBody !== null) {
          this.logger.log(
            `[IDEMPOTENCY_REPLAY] Retornando resposta em cache (${options.scope}, user=${options.userId}, key=${rawKey})`,
          );
          const cached = existing.responseBody as Record<string, unknown>;
          return (
            typeof cached === 'object' && cached !== null && !Array.isArray(cached)
              ? { ...cached, idempotentReplay: true }
              : cached
          ) as T;
        }

        if (existing.status === 'in_progress') {
          throw new ConflictException(
            'Esta operação financeira já está em processamento para a Idempotency-Key informada. Aguarde a conclusão.',
          );
        }
      }

      // Cria ou reativa o registo como in_progress antes de executar a mutação financeira
      let recordId: string;
      if (existing) {
        const updated = await this.prisma.financialIdempotencyRecord.update({
          where: { id: existing.id },
          data: {
            requestHash,
            status: 'in_progress',
            statusCode: options.statusCode ?? null,
            responseBody: null as any,
            expiresAt,
          },
        });
        recordId = updated.id;
      } else {
        try {
          const created = await this.prisma.financialIdempotencyRecord.create({
            data: {
              idempotencyKey: rawKey,
              scope: options.scope,
              userId: options.userId,
              requestHash,
              status: 'in_progress',
              statusCode: options.statusCode ?? null,
              expiresAt,
            },
          });
          recordId = created.id;
        } catch (createErr: any) {
          if (createErr?.code === 'P2002') {
            throw new ConflictException(
              'Pedido financeiro duplicado detetado simultaneamente para a mesma Idempotency-Key.',
            );
          }
          throw createErr;
        }
      }

      try {
        const result = await executor();
        const serialized = JSON.parse(JSON.stringify(result));
        const resObj =
          typeof serialized === 'object' && serialized !== null
            ? (serialized as Record<string, any>)
            : {};
        const resourceId: string | null =
          resObj.payment?.id ||
          resObj.withdrawal?.id ||
          resObj.refund?.id ||
          resObj.id ||
          null;

        await this.prisma.financialIdempotencyRecord.update({
          where: { id: recordId },
          data: {
            status: 'completed',
            statusCode: options.statusCode ?? 200,
            responseBody: serialized,
            resourceId,
          },
        });

        return result;
      } catch (execErr) {
        await this.prisma.financialIdempotencyRecord
          .update({
            where: { id: recordId },
            data: { status: 'failed' },
          })
          .catch(() => {});
        throw execErr;
      }
    } finally {
      await releaseLock();
    }
  }
}
