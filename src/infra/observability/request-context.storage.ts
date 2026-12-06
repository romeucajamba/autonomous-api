import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestCorrelationContext {
  requestId: string;
  tenantId: string;
  userId?: string | null;
  userRole?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  method?: string;
  route?: string;
  /** Acumuladores de profiling de queries Prisma dentro desta requisição */
  dbQueryCount: number;
  dbDurationMs: number;
  slowQueries: Array<{ target: string; durationMs: number }>;
}

const requestContextStorage = new AsyncLocalStorage<RequestCorrelationContext>();

export function runWithRequestContext<T>(
  context: RequestCorrelationContext,
  callback: () => T,
): T {
  return requestContextStorage.run(context, callback);
}

export function getRequestContext(): RequestCorrelationContext | undefined {
  return requestContextStorage.getStore();
}

export function updateRequestContext(
  patch: Partial<RequestCorrelationContext>,
): void {
  const store = requestContextStorage.getStore();
  if (!store) return;
  Object.assign(store, patch);
}

export function recordQueryInCurrentRequest(
  target: string,
  durationMs: number,
  slowThresholdMs = 200,
): void {
  const store = requestContextStorage.getStore();
  if (!store) return;
  store.dbQueryCount += 1;
  store.dbDurationMs += durationMs;
  if (durationMs >= slowThresholdMs && store.slowQueries.length < 10) {
    store.slowQueries.push({
      target,
      durationMs: Number(durationMs.toFixed(2)),
    });
  }
}

export function resolveTenantIdFromRequest(req: {
  headers?: Record<string, unknown>;
  user?: { profileId?: string; sub?: string; tenantId?: string };
}): string {
  const headerVal =
    req.headers?.['x-tenant-id'] ?? req.headers?.['X-Tenant-Id'];
  if (typeof headerVal === 'string' && headerVal.trim().length > 0) {
    return headerVal.trim().slice(0, 80);
  }
  if (Array.isArray(headerVal) && typeof headerVal[0] === 'string' && headerVal[0].trim()) {
    return headerVal[0].trim().slice(0, 80);
  }
  if (req.user?.tenantId) return String(req.user.tenantId);
  if (req.user?.profileId) return String(req.user.profileId);
  if (req.user?.sub) return String(req.user.sub);
  return 'autonomous-default';
}
