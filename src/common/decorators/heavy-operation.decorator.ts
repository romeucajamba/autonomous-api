import { SetMetadata } from '@nestjs/common';

export const HEAVY_OPERATION_META_KEY = 'security:heavy_operation';

export interface HeavyOperationOptions {
  /** Nome lógico do recurso/bulkhead (ex.: 'finance-export', 'reconciliation-run') */
  key: string;
  /** Máximo de execuções simultâneas permitidas na instância da API */
  maxConcurrent: number;
  /** Máximo de execuções simultâneas por actor (utilizador autenticado ou IP) */
  maxPerActor?: number;
  /** Timeout máximo em milissegundos antes de retornar HTTP 504 */
  timeoutMs: number;
}

/**
 * Marca um endpoint pesado para aplicação automática de Bulkhead (limite de concorrência)
 * e Timeout estrito, prevenindo exaustão de CPU, RAM e pool de conexões PostgreSQL.
 */
export const HeavyOperation = (options: HeavyOperationOptions) =>
  SetMetadata(HEAVY_OPERATION_META_KEY, options);
