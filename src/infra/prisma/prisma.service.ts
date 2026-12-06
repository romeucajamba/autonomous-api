import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '../../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { env } from '../../config/env.config.js';
import { recordQueryInCurrentRequest } from '../observability/request-context.storage.js';

export type PrismaQueryObserver = (event: {
  target: string;
  durationMs: number;
}) => void;

function summarizeSqlTarget(rawQuery: string): string {
  const clean = (rawQuery || '').replace(/\s+/g, ' ').trim();
  const opMatch = clean.match(/^(SELECT|INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK)/i);
  const op = opMatch ? opMatch[1].toUpperCase() : 'SQL';
  const tableMatch =
    clean.match(/\bFROM\s+"?(?:public"\.")?([a-zA-Z0-9_]+)"?/i) ||
    clean.match(/\bINTO\s+"?(?:public"\.")?([a-zA-Z0-9_]+)"?/i) ||
    clean.match(/\bUPDATE\s+"?(?:public"\.")?([a-zA-Z0-9_]+)"?/i);
  const table = tableMatch ? tableMatch[1] : 'raw';
  return `${op} ${table}`;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private pool: pg.Pool;
  private queryObserver?: PrismaQueryObserver;

  constructor() {
    const pool = new pg.Pool({
      connectionString: env.DATABASE_URL,
      max: 20,
      min: 2,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    pool.on('error', (err) => {
      this.logger.error('Unexpected error on idle PostgreSQL client', err);
    });

    const adapter = new PrismaPg(pool);

    super({
      adapter,
      log:
        env.NODE_ENV === 'development'
          ? [
              { emit: 'event', level: 'query' },
              { emit: 'stdout', level: 'info' },
              { emit: 'stdout', level: 'warn' },
              { emit: 'stdout', level: 'error' },
            ]
          : [
              { emit: 'event', level: 'query' },
              { emit: 'stdout', level: 'warn' },
              { emit: 'stdout', level: 'error' },
            ],
    });

    this.pool = pool;

    // Instrumentação automática de queries Prisma (latência, slow queries e profiling por requisição)
    (this as any).$on?.('query', (event: { query?: string; duration?: number }) => {
      const durationMs = Number(event?.duration ?? 0);
      const target = summarizeSqlTarget(event?.query || '');
      const slowThreshold = Number(
        process.env.PRISMA_SLOW_QUERY_MS || env.PRISMA_SLOW_QUERY_MS || 200,
      );

      recordQueryInCurrentRequest(target, durationMs, slowThreshold);
      this.queryObserver?.({ target, durationMs });

      if (durationMs >= slowThreshold) {
        this.logger.warn(
          `[PRISMA_SLOW_QUERY] ${target} levou ${durationMs}ms (limite: ${slowThreshold}ms)`,
        );
      }
    });
  }

  /**
   * Regista observador externo (ex.: MetricsRegistryService) para recolha automática de métricas Prisma
   */
  setQueryObserver(observer: PrismaQueryObserver): void {
    this.queryObserver = observer;
  }

  async onModuleInit() {
    try {
      await this.$connect();
      this.logger.log('Connected to PostgreSQL (PostgreSQL 18 via Prisma ORM 7)');
    } catch (error) {
      this.logger.error('Failed to connect to PostgreSQL during initialization:', error);
      throw error;
    }
  }

  async onModuleDestroy() {
    try {
      await this.$disconnect();
      await this.pool.end();
      this.logger.log('PostgreSQL connection pool closed.');
    } catch (error) {
      this.logger.error('Error while disconnecting from PostgreSQL:', error);
    }
  }

  async isHealthy(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.error('Database health check failed:', error);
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
