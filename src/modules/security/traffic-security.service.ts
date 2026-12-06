import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Request } from 'express';
import { RedisService } from '../../infra/redis/redis.service.js';
import { env } from '../../config/env.config.js';

export interface WafInspectionResult {
  blocked: boolean;
  rule?: string;
  target?: 'url' | 'query' | 'headers' | 'body';
  matchedSample?: string;
}

export interface IpBlockStatus {
  blocked: boolean;
  retryAfterSeconds: number;
  reason?: string;
  level?: number;
}

export interface SecurityIncidentRecord {
  timestamp: string;
  ip: string;
  type: 'WAF_VIOLATION' | 'ANOMALY_BURST' | 'ANOMALY_SCAN' | 'AUTO_BAN';
  ruleOrReason: string;
  path: string;
}

interface MemoryBanRecord {
  expiresAt: number;
  reason: string;
  level: number;
}

interface MemoryCounterRecord {
  count: number;
  expiresAt: number;
}

/**
 * Motor interno de WAF (Web Application Firewall) e Detecção de Tráfego Anómalo.
 *
 * - Zero dependências externas e zero variáveis de ambiente adicionais.
 * - Inspecciona padrões maliciosos de alto grau de confiança (SQLi, XSS, Path Traversal,
 *   Command Injection, Scanners ofensivos, HTTP Request Smuggling / Null-Bytes).
 * - Detecta picos súbitos (bursts), credential stuffing (rajadas de 401/403) e varreduras (404),
 *   aplicando bloqueio automático temporário progressivo via Redis (com fallback em memória limitado).
 */
@Injectable()
export class TrafficSecurityService {
  private readonly logger = new Logger(TrafficSecurityService.name);

  private static readonly MAX_MEMORY_ENTRIES = 10_000;
  private static readonly MAX_BODY_INSPECT_BYTES = 16_384;
  private static readonly MAX_INCIDENTS_HISTORY = 50;

  // Limiares de detecção de anomalia configuráveis via variáveis de ambiente (Secção 15)
  private static readonly BURST_WINDOW_SEC = 10;
  private static readonly ERROR_WINDOW_SEC = 60;
  private static readonly ANOMALY_SCORE_WINDOW_SEC = 300;
  private static readonly ANOMALY_BAN_SCORE_THRESHOLD = 100;

  private getBurstThreshold(): number {
    return env.WAF_BURST_THRESHOLD_10S;
  }

  private getAuthErrorThreshold(): number {
    return env.WAF_AUTH_ERRORS_THRESHOLD_60S;
  }

  private getNotFoundScanThreshold(): number {
    return env.WAF_NOT_FOUND_THRESHOLD_60S;
  }

  private getBanDurationsSec(): number[] {
    const parsed = (env.WAF_BAN_DURATIONS_SECONDS || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    return parsed.length > 0 ? parsed : [600, 1800, 7200];
  }

  private static readonly SCANNER_UA_PATTERN =
    /\b(sqlmap|nikto|nmap|masscan|acunetix|nessus|wpscan|dirbuster|gobuster|hydra|zgrab|nuclei|havij|arachni|skipfish|netsparker|burpsuite|ffuf)\b/i;

  private static readonly SENSITIVE_PATH_PATTERN =
    /(^|\/)(\.env(\.[a-z]+)?|\.git(\/|$)|\.htaccess|\.htpasswd|wp-admin|wp-login\.php|xmlrpc\.php|phpmyadmin|pma|cgi-bin\/|etc\/passwd|proc\/self\/|actuator(\/|$))/i;

  private static readonly PATH_TRAVERSAL_PATTERN =
    /(\.\.[/\\]|%2e%2e(%2f|%5c)|%252e%252e|\.\.%2f|\.\.%5c)/i;

  private static readonly SQLI_PATTERN =
    /(\bunion\s+(all\s+)?select\b|'\s*or\s+['"]?\d+['"]?\s*=\s*['"]?\d+|'\s*or\s+'[^']+'\s*=\s*'[^']+'|;\s*(drop|truncate|alter|delete)\s+table\b|\b(sleep|benchmark|pg_sleep)\s*\(\s*\d|\bwaitfor\s+delay\b|\bxp_cmdshell\b|\binformation_schema\.(tables|columns)\b)/i;

  private static readonly XSS_PATTERN =
    /(<script[\s>]|<\/script>|javascript:\s*[a-z_(]|on(error|load|click|mouseover|focus)\s*=\s*['"]?[a-z_(]|<iframe[\s>]|<svg[^>]+on\w+\s*=)/i;

  private static readonly CMD_INJECTION_PATTERN =
    /([;&|`]\s*(cat|wget|curl|nc|ncat|bash|sh|chmod|chown|id|whoami|uname)\b|\$\(\s*(curl|wget|sh|bash|id|cat)\b)/i;

  private readonly memoryBans = new Map<string, MemoryBanRecord>();
  private readonly memoryCounters = new Map<string, MemoryCounterRecord>();
  private readonly recentIncidents: SecurityIncidentRecord[] = [];
  private totalWafBlocked = 0;
  private totalAutoBans = 0;

  constructor(@Optional() private readonly redisService?: RedisService) {}

  private normalizeIp(ip?: string): string {
    if (!ip) return 'unknown';
    return ip.replace(/^::ffff:/, '').trim() || 'unknown';
  }

  private safeDecodeUri(value: string): string {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  private pushIncident(incident: SecurityIncidentRecord): void {
    this.recentIncidents.unshift(incident);
    if (this.recentIncidents.length > TrafficSecurityService.MAX_INCIDENTS_HISTORY) {
      this.recentIncidents.length = TrafficSecurityService.MAX_INCIDENTS_HISTORY;
    }
  }

  private pruneMapIfNeeded<T extends { expiresAt: number }>(map: Map<string, T>): void {
    const now = Date.now();
    if (map.size < TrafficSecurityService.MAX_MEMORY_ENTRIES) return;
    for (const [k, v] of map.entries()) {
      if (v.expiresAt <= now) map.delete(k);
    }
    if (map.size >= TrafficSecurityService.MAX_MEMORY_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest) map.delete(oldest);
    }
  }

  private async incrementCounter(
    key: string,
    delta: number,
    ttlSeconds: number,
  ): Promise<number> {
    if (this.redisService) {
      try {
        const client = this.redisService.getClient();
        if (client && client.status === 'ready') {
          const val =
            delta === 1 ? await client.incr(key) : await client.incrby(key, delta);
          if (val === delta) {
            await client.expire(key, ttlSeconds);
          }
          return val;
        }
      } catch {
        // Fallback em memória abaixo
      }
    }

    const now = Date.now();
    this.pruneMapIfNeeded(this.memoryCounters);
    const existing = this.memoryCounters.get(key);
    if (!existing || existing.expiresAt <= now) {
      const next: MemoryCounterRecord = {
        count: delta,
        expiresAt: now + ttlSeconds * 1000,
      };
      this.memoryCounters.set(key, next);
      return next.count;
    }
    existing.count += delta;
    return existing.count;
  }

  /**
   * Motor WAF in-app: inspecciona URL, query, headers e body JSON antes de chegar aos controllers.
   */
  inspectRequest(req: Pick<Request, 'originalUrl' | 'url' | 'headers' | 'body' | 'method'>): WafInspectionResult {
    const rawUrl = String(req.originalUrl || req.url || '/');
    const decodedUrl = this.safeDecodeUri(rawUrl);
    const headers = req.headers || {};

    // 1. Protocol Abuse / HTTP Request Smuggling / Null-Bytes
    if (rawUrl.includes('\0') || rawUrl.toLowerCase().includes('%00')) {
      return { blocked: true, rule: 'WAF_NULL_BYTE', target: 'url' };
    }
    if (headers['transfer-encoding'] && headers['content-length']) {
      return { blocked: true, rule: 'WAF_REQUEST_SMUGGLING', target: 'headers' };
    }
    if (Array.isArray(headers['content-length'])) {
      return { blocked: true, rule: 'WAF_DUPLICATE_CONTENT_LENGTH', target: 'headers' };
    }
    const method = String(req.method || 'GET').toUpperCase();
    if (['TRACE', 'TRACK', 'CONNECT'].includes(method)) {
      return { blocked: true, rule: 'WAF_DISALLOWED_METHOD', target: 'headers' };
    }

    // 2. Scanners / Bots ofensivos conhecidos
    const userAgent = String(headers['user-agent'] || '');
    if (userAgent && TrafficSecurityService.SCANNER_UA_PATTERN.test(userAgent)) {
      return {
        blocked: true,
        rule: 'WAF_SCANNER_BOT',
        target: 'headers',
        matchedSample: userAgent.slice(0, 64),
      };
    }

    // 3. Ficheiros sensíveis e rotas de exploração (/.env, /.git, /wp-admin, /etc/passwd)
    const pathOnly = decodedUrl.split('?')[0] || '';
    if (TrafficSecurityService.SENSITIVE_PATH_PATTERN.test(pathOnly)) {
      return {
        blocked: true,
        rule: 'WAF_SENSITIVE_PATH',
        target: 'url',
        matchedSample: pathOnly.slice(0, 80),
      };
    }

    // 4. Path Traversal na URL / Query
    if (
      TrafficSecurityService.PATH_TRAVERSAL_PATTERN.test(rawUrl) ||
      TrafficSecurityService.PATH_TRAVERSAL_PATTERN.test(decodedUrl)
    ) {
      return {
        blocked: true,
        rule: 'WAF_PATH_TRAVERSAL',
        target: 'url',
        matchedSample: decodedUrl.slice(0, 80),
      };
    }

    // 5. SQLi / XSS / Command Injection na URL e Query String
    const queryIndex = decodedUrl.indexOf('?');
    const queryPart = queryIndex >= 0 ? decodedUrl.slice(queryIndex + 1) : '';
    if (queryPart) {
      if (TrafficSecurityService.SQLI_PATTERN.test(queryPart)) {
        return { blocked: true, rule: 'WAF_SQL_INJECTION', target: 'query' };
      }
      if (TrafficSecurityService.XSS_PATTERN.test(queryPart)) {
        return { blocked: true, rule: 'WAF_XSS_PAYLOAD', target: 'query' };
      }
      if (TrafficSecurityService.CMD_INJECTION_PATTERN.test(queryPart)) {
        return { blocked: true, rule: 'WAF_COMMAND_INJECTION', target: 'query' };
      }
    }

    // 6. Inspecção em cabeçalhos propensos a injeção (Referer, X-Forwarded-Host)
    const referer = String(headers['referer'] || '');
    if (
      referer &&
      (TrafficSecurityService.XSS_PATTERN.test(referer) ||
        TrafficSecurityService.SQLI_PATTERN.test(referer))
    ) {
      return { blocked: true, rule: 'WAF_HEADER_INJECTION', target: 'headers' };
    }

    // 7. Inspecção segura de Body JSON (ignora webhooks externos brutos e multipart)
    const contentType = String(headers['content-type'] || '').toLowerCase();
    const isWebhook = pathOnly.includes('/webhooks/');
    if (
      !isWebhook &&
      req.body &&
      typeof req.body === 'object' &&
      !Buffer.isBuffer(req.body) &&
      !contentType.includes('multipart/form-data')
    ) {
      let serialized = '';
      try {
        serialized = JSON.stringify(req.body);
      } catch {
        serialized = '';
      }
      if (serialized.length > TrafficSecurityService.MAX_BODY_INSPECT_BYTES) {
        serialized = serialized.slice(0, TrafficSecurityService.MAX_BODY_INSPECT_BYTES);
      }
      if (serialized) {
        if (TrafficSecurityService.SQLI_PATTERN.test(serialized)) {
          return { blocked: true, rule: 'WAF_SQL_INJECTION', target: 'body' };
        }
        if (TrafficSecurityService.XSS_PATTERN.test(serialized)) {
          return { blocked: true, rule: 'WAF_XSS_PAYLOAD', target: 'body' };
        }
      }
    }

    return { blocked: false };
  }

  /**
   * Verifica se o IP está temporariamente bloqueado por comportamento anómalo ou ataques WAF.
   */
  async checkIpBlocked(rawIp?: string): Promise<IpBlockStatus> {
    const ip = this.normalizeIp(rawIp);
    if (ip === 'unknown') {
      return { blocked: false, retryAfterSeconds: 0 };
    }

    const now = Date.now();
    const memBan = this.memoryBans.get(ip);
    if (memBan) {
      if (memBan.expiresAt > now) {
        return {
          blocked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((memBan.expiresAt - now) / 1000)),
          reason: memBan.reason,
          level: memBan.level,
        };
      }
      this.memoryBans.delete(ip);
    }

    if (this.redisService) {
      try {
        const redisBan = await this.redisService.get<MemoryBanRecord>(`sec:ip_ban:${ip}`);
        if (redisBan && typeof redisBan === 'object' && redisBan.expiresAt > now) {
          return {
            blocked: true,
            retryAfterSeconds: Math.max(1, Math.ceil((redisBan.expiresAt - now) / 1000)),
            reason: redisBan.reason,
            level: redisBan.level,
          };
        }
      } catch {
        // Fail-open se Redis estiver temporariamente indisponível
      }
    }

    return { blocked: false, retryAfterSeconds: 0 };
  }

  private async addAnomalyScore(
    ip: string,
    points: number,
    reason: string,
    path: string,
  ): Promise<boolean> {
    const score = await this.incrementCounter(
      `sec:anomaly_score:${ip}`,
      points,
      TrafficSecurityService.ANOMALY_SCORE_WINDOW_SEC,
    );

    if (score >= TrafficSecurityService.ANOMALY_BAN_SCORE_THRESHOLD) {
      const level = await this.incrementCounter(`sec:ip_ban_level:${ip}`, 1, 86_400);
      const banDurations = this.getBanDurationsSec();
      const durationIdx = Math.min(Math.max(0, level - 1), banDurations.length - 1);
      const banSeconds = banDurations[durationIdx];
      const record: MemoryBanRecord = {
        expiresAt: Date.now() + banSeconds * 1000,
        reason,
        level,
      };

      this.pruneMapIfNeeded(this.memoryBans);
      this.memoryBans.set(ip, record);
      this.totalAutoBans += 1;

      if (this.redisService) {
        await Promise.all([
          this.redisService.set(`sec:ip_ban:${ip}`, record, banSeconds).catch(() => {}),
          this.redisService.del(`sec:anomaly_score:${ip}`).catch(() => {}),
        ]);
      }
      this.memoryCounters.delete(`sec:anomaly_score:${ip}`);

      this.logger.warn(
        `[SECURITY_ANOMALY_AUTO_BAN] IP ${ip} bloqueado automaticamente por ${banSeconds}s (nível ${level}) | Motivo: ${reason} | Rota: ${path}`,
      );
      this.pushIncident({
        timestamp: new Date().toISOString(),
        ip,
        type: 'AUTO_BAN',
        ruleOrReason: `${reason} (level=${level}, ttl=${banSeconds}s)`,
        path,
      });
      return true;
    }
    return false;
  }

  async recordWafViolation(rawIp: string, rule: string, path: string): Promise<void> {
    const ip = this.normalizeIp(rawIp);
    this.totalWafBlocked += 1;
    this.logger.warn(`[WAF_BLOCKED] IP=${ip} | Regra=${rule} | Rota=${path}`);
    this.pushIncident({
      timestamp: new Date().toISOString(),
      ip,
      type: 'WAF_VIOLATION',
      ruleOrReason: rule,
      path,
    });
    if (ip !== 'unknown') {
      await this.addAnomalyScore(ip, 55, `WAF:${rule}`, path);
    }
  }

  async recordRequestBurst(rawIp: string, path: string): Promise<boolean> {
    const ip = this.normalizeIp(rawIp);
    if (ip === 'unknown') return false;

    const hits = await this.incrementCounter(
      `sec:burst:${ip}`,
      1,
      TrafficSecurityService.BURST_WINDOW_SEC,
    );
    if (hits === this.getBurstThreshold() + 1) {
      this.pushIncident({
        timestamp: new Date().toISOString(),
        ip,
        type: 'ANOMALY_BURST',
        ruleOrReason: `SPIKE_${hits}_REQ_IN_${TrafficSecurityService.BURST_WINDOW_SEC}S`,
        path,
      });
      return this.addAnomalyScore(ip, 60, 'ANOMALY_TRAFFIC_SPIKE', path);
    }
    return false;
  }

  async recordResponseOutcome(
    rawIp: string,
    statusCode: number,
    path: string,
  ): Promise<void> {
    const ip = this.normalizeIp(rawIp);
    if (ip === 'unknown') return;

    if (statusCode === 401 || statusCode === 403) {
      const authErrors = await this.incrementCounter(
        `sec:err_auth:${ip}`,
        1,
        TrafficSecurityService.ERROR_WINDOW_SEC,
      );
      if (authErrors === this.getAuthErrorThreshold()) {
        this.pushIncident({
          timestamp: new Date().toISOString(),
          ip,
          type: 'ANOMALY_SCAN',
          ruleOrReason: `AUTH_ERROR_BURST_${authErrors}_IN_60S`,
          path,
        });
        await this.addAnomalyScore(ip, 60, 'CREDENTIAL_STUFFING_OR_AUTH_ABUSE', path);
      }
    } else if (statusCode === 404) {
      const notFoundErrors = await this.incrementCounter(
        `sec:err_404:${ip}`,
        1,
        TrafficSecurityService.ERROR_WINDOW_SEC,
      );
      if (notFoundErrors === this.getNotFoundScanThreshold()) {
        this.pushIncident({
          timestamp: new Date().toISOString(),
          ip,
          type: 'ANOMALY_SCAN',
          ruleOrReason: `NOT_FOUND_SCAN_${notFoundErrors}_IN_60S`,
          path,
        });
        await this.addAnomalyScore(ip, 60, 'ENDPOINT_ENUMERATION_SCAN', path);
      }
    }
  }

  /**
   * Desbloqueio administrativo manual de um IP.
   */
  async unblockIp(rawIp: string): Promise<{ ip: string; unblocked: boolean }> {
    const ip = this.normalizeIp(rawIp);
    this.memoryBans.delete(ip);
    this.memoryCounters.delete(`sec:anomaly_score:${ip}`);
    this.memoryCounters.delete(`sec:ip_ban_level:${ip}`);
    this.memoryCounters.delete(`sec:burst:${ip}`);
    this.memoryCounters.delete(`sec:err_auth:${ip}`);
    this.memoryCounters.delete(`sec:err_404:${ip}`);

    if (this.redisService) {
      await Promise.all([
        this.redisService.del(`sec:ip_ban:${ip}`).catch(() => {}),
        this.redisService.del(`sec:anomaly_score:${ip}`).catch(() => {}),
        this.redisService.del(`sec:ip_ban_level:${ip}`).catch(() => {}),
        this.redisService.del(`sec:burst:${ip}`).catch(() => {}),
        this.redisService.del(`sec:err_auth:${ip}`).catch(() => {}),
        this.redisService.del(`sec:err_404:${ip}`).catch(() => {}),
      ]);
    }

    return { ip, unblocked: true };
  }

  getSecurityStatus() {
    const now = Date.now();
    const activeBans = Array.from(this.memoryBans.entries())
      .filter(([, rec]) => rec.expiresAt > now)
      .map(([ip, rec]) => ({
        ip,
        level: rec.level,
        reason: rec.reason,
        retryAfterSeconds: Math.max(1, Math.ceil((rec.expiresAt - now) / 1000)),
      }));

    return {
      wafEnabled: true,
      anomalyDetectionEnabled: true,
      thresholds: {
        burstRequestsPer10s: this.getBurstThreshold(),
        authErrorsPer60s: this.getAuthErrorThreshold(),
        notFoundScansPer60s: this.getNotFoundScanThreshold(),
        autoBanScoreThreshold: TrafficSecurityService.ANOMALY_BAN_SCORE_THRESHOLD,
        progressiveBanDurationsSeconds: this.getBanDurationsSec(),
      },
      totals: {
        wafBlocked: this.totalWafBlocked,
        autoBans: this.totalAutoBans,
        activeMemoryBans: activeBans.length,
      },
      activeBans,
      recentIncidents: this.recentIncidents.slice(0, 20),
    };
  }

  resetMemoryState(): void {
    this.memoryBans.clear();
    this.memoryCounters.clear();
    this.recentIncidents.length = 0;
    this.totalWafBlocked = 0;
    this.totalAutoBans = 0;
  }
}
