import { Injectable, NestMiddleware } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { TrafficSecurityService } from '../../modules/security/traffic-security.service.js';

const HEALTH_BYPASS_PATHS = new Set([
  '/health',
  '/health/live',
  '/health/ready',
  '/api/health',
  '/api/health/live',
  '/api/health/ready',
  '/nginx-health',
]);

/**
 * Middleware global de WAF (Web Application Firewall) e Detecção de Tráfego Anómalo.
 *
 * Actua antes de Guards, Pipes e Controllers para descartar tráfego malicioso,
 * bots ofensivos e IPs em bloqueio automático temporário com custo mínimo de CPU.
 */
@Injectable()
export class WafAnomalyMiddleware implements NestMiddleware {
  constructor(private readonly trafficSecurity: TrafficSecurityService) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const path = (req.originalUrl || req.url || '/').split('?')[0] || '/';
    if (HEALTH_BYPASS_PATHS.has(path)) {
      next();
      return;
    }

    const clientIp =
      req.ip ||
      (typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : undefined) ||
      req.socket?.remoteAddress ||
      'unknown';

    // 1. Verificar se o IP se encontra em bloqueio automático temporário
    const blockStatus = await this.trafficSecurity.checkIpBlocked(clientIp);
    if (blockStatus.blocked) {
      res.setHeader('Retry-After', String(blockStatus.retryAfterSeconds));
      res.status(429).json({
        statusCode: 429,
        code: 'IP_TEMPORARILY_BLOCKED',
        message:
          'Tráfego anómalo ou malicioso detectado. O seu endereço IP foi temporariamente bloqueado por segurança.',
        retryAfterSeconds: blockStatus.retryAfterSeconds,
        timestamp: new Date().toISOString(),
        path,
      });
      return;
    }

    // 2. Inspecção WAF in-app (SQLi, XSS, Path Traversal, Scanners, Request Smuggling)
    const wafResult = this.trafficSecurity.inspectRequest(req);
    if (wafResult.blocked && wafResult.rule) {
      await this.trafficSecurity.recordWafViolation(clientIp, wafResult.rule, path);
      res.status(403).json({
        statusCode: 403,
        code: 'WAF_BLOCKED',
        message: 'Pedido bloqueado pela política de segurança da aplicação (WAF).',
        rule: wafResult.rule,
        timestamp: new Date().toISOString(),
        path,
      });
      return;
    }

    // 3. Rastreamento de picos súbitos (burst DDoS camada 7)
    const bannedByBurst = await this.trafficSecurity.recordRequestBurst(clientIp, path);
    if (bannedByBurst) {
      const updatedBlock = await this.trafficSecurity.checkIpBlocked(clientIp);
      res.setHeader('Retry-After', String(updatedBlock.retryAfterSeconds || 600));
      res.status(429).json({
        statusCode: 429,
        code: 'IP_TEMPORARILY_BLOCKED',
        message:
          'Pico anómalo de pedidos detectado. O acesso foi temporariamente limitado por segurança.',
        retryAfterSeconds: updatedBlock.retryAfterSeconds || 600,
        timestamp: new Date().toISOString(),
        path,
      });
      return;
    }

    // 4. Analisar resultado HTTP (detecção de credential stuffing 401/403 e scans 404)
    res.on('finish', () => {
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 404) {
        void this.trafficSecurity.recordResponseOutcome(clientIp, res.statusCode, path);
      }
    });

    next();
  }
}
