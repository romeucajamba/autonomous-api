import crypto from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../../infra/redis/redis.service.js';
import { env } from '../../config/env.config.js';

export interface IssuedAuthChallenge {
  token: string;
  type: 'arithmetic';
  question: string;
  expiresInSeconds: number;
  instructions: string;
}

export interface ChallengeVerificationResult {
  valid: boolean;
  reason?: string;
}

interface ChallengeTokenPayload {
  /** Nonce único anti-replay */
  n: string;
  /** Timestamp de expiração em ms */
  e: number;
  /** Hash truncado do IP (opcional) */
  ip: string;
  /** HMAC da resposta esperada ligada ao nonce e expiração */
  h: string;
}

/**
 * Serviço interno de desafio anti-bot (CAPTCHA lógico / HMAC sem dependências externas).
 *
 * - Usa exclusivamente Node `crypto` + `JWT_SECRET` existente + `RedisService` (uso único / anti-replay).
 * - Exigido automaticamente após múltiplas tentativas falhadas de login (ex.: >= 3 falhas).
 * - Cada desafio expira em 3 minutos e é queimado (single-use) na primeira tentativa de validação.
 */
@Injectable()
export class AuthChallengeService {
  private readonly logger = new Logger(AuthChallengeService.name);
  private static readonly MAX_MEMORY_NONCES = 5000;
  private readonly consumedNoncesMemory = new Map<string, number>();

  constructor(
    @Optional() private readonly redisService?: RedisService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  private getChallengeTtlSeconds(): number {
    const raw = Number(
      this.configService?.get<string>('AUTH_CHALLENGE_TTL_SECONDS') ||
        process.env.AUTH_CHALLENGE_TTL_SECONDS ||
        env.AUTH_CHALLENGE_TTL_SECONDS,
    );
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 180;
  }

  private getSigningSecret(): string {
    const dedicatedSecret = (
      this.configService?.get<string>('AUTH_CHALLENGE_SECRET') ||
      process.env.AUTH_CHALLENGE_SECRET ||
      env.AUTH_CHALLENGE_SECRET ||
      ''
    ).trim();
    const baseSecret =
      dedicatedSecret ||
      this.configService?.get<string>('JWT_SECRET') ||
      process.env.JWT_SECRET ||
      env.JWT_SECRET;
    return crypto
      .createHash('sha256')
      .update(`autonomous:auth-challenge:${baseSecret}`)
      .digest('hex');
  }

  private hashIp(ip?: string): string {
    if (!ip || ip === 'unknown') return '';
    return crypto
      .createHash('sha256')
      .update(ip.trim().toLowerCase())
      .digest('hex')
      .slice(0, 16);
  }

  private signValue(data: string): string {
    return crypto
      .createHmac('sha256', this.getSigningSecret())
      .update(data)
      .digest('hex');
  }

  private safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  private pruneMemoryNonces(now: number): void {
    if (this.consumedNoncesMemory.size < AuthChallengeService.MAX_MEMORY_NONCES) {
      return;
    }
    for (const [nonce, expiresAt] of this.consumedNoncesMemory.entries()) {
      if (expiresAt <= now) {
        this.consumedNoncesMemory.delete(nonce);
      }
    }
    if (this.consumedNoncesMemory.size >= AuthChallengeService.MAX_MEMORY_NONCES) {
      const oldestKey = this.consumedNoncesMemory.keys().next().value;
      if (oldestKey) this.consumedNoncesMemory.delete(oldestKey);
    }
  }

  /**
   * Emite um desafio aritmético assinado com HMAC-SHA256 e uso único.
   */
  async issueChallenge(context?: {
    ip?: string;
    identifier?: string;
  }): Promise<IssuedAuthChallenge> {
    const nonce = crypto.randomBytes(16).toString('hex');
    const a = crypto.randomInt(6, 29);
    const b = crypto.randomInt(2, 19);
    const useAddition = crypto.randomInt(0, 2) === 0;
    const left = useAddition ? a : Math.max(a, b);
    const right = useAddition ? b : Math.min(a, b);
    const answer = String(useAddition ? left + right : left - right);
    const question = useAddition
      ? `Quanto é ${left} + ${right}?`
      : `Quanto é ${left} - ${right}?`;

    const ttlSeconds = this.getChallengeTtlSeconds();
    const expiresAt = Date.now() + ttlSeconds * 1000;
    const ipHash = this.hashIp(context?.ip);
    const answerHash = this.signValue(`${nonce}:${answer}:${expiresAt}:${ipHash}`);

    const payload: ChallengeTokenPayload = {
      n: nonce,
      e: expiresAt,
      ip: ipHash,
      h: answerHash,
    };

    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const tokenSig = this.signValue(payloadB64);
    const token = `${payloadB64}.${tokenSig}`;

    return {
      token,
      type: 'arithmetic',
      question,
      expiresInSeconds: ttlSeconds,
      instructions:
        'Envie o token e a resposta numérica nos campos challengeToken/challengeAnswer ou cabeçalhos X-Auth-Challenge-Token e X-Auth-Challenge-Answer.',
    };
  }

  /**
   * Valida e consome (single-use) o desafio anti-bot.
   */
  async verifyChallenge(
    token: string | undefined,
    answer: string | number | undefined,
    context?: { ip?: string },
  ): Promise<ChallengeVerificationResult> {
    if (!token || answer === undefined || answer === null || String(answer).trim() === '') {
      return { valid: false, reason: 'Desafio anti-bot não fornecido.' };
    }

    const parts = token.trim().split('.');
    if (parts.length !== 2) {
      return { valid: false, reason: 'Formato de token de desafio inválido.' };
    }

    const [payloadB64, providedSig] = parts;
    const expectedSig = this.signValue(payloadB64);
    if (!this.safeEqual(providedSig, expectedSig)) {
      return { valid: false, reason: 'Assinatura do desafio inválida.' };
    }

    let payload: ChallengeTokenPayload;
    try {
      payload = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      ) as ChallengeTokenPayload;
    } catch {
      return { valid: false, reason: 'Payload do desafio corrompido.' };
    }

    const now = Date.now();
    if (!payload?.n || !payload?.e || !payload?.h || payload.e <= now) {
      return { valid: false, reason: 'Desafio expirado. Solicite um novo desafio.' };
    }

    // Verifica binding de IP se ambos estiverem presentes
    const currentIpHash = this.hashIp(context?.ip);
    if (payload.ip && currentIpHash && !this.safeEqual(payload.ip, currentIpHash)) {
      return { valid: false, reason: 'Desafio emitido para outra origem de rede.' };
    }

    // Protecção anti-replay: cada desafio só pode ser validado uma única vez
    const consumedKey = `auth:challenge:used:${payload.n}`;
    if (this.consumedNoncesMemory.has(payload.n)) {
      return { valid: false, reason: 'Desafio já utilizado (replay bloqueado).' };
    }

    if (this.redisService) {
      try {
        const alreadyUsed = await this.redisService.get<string>(consumedKey);
        if (alreadyUsed) {
          return { valid: false, reason: 'Desafio já utilizado (replay bloqueado).' };
        }
      } catch (err) {
        this.logger.warn(
          `[AUTH_CHALLENGE_REDIS_WARN] Fallback em memória activado: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Marca imediatamente como consumido (mesmo se a resposta estiver errada — impede brute-force no mesmo token)
    this.pruneMemoryNonces(now);
    this.consumedNoncesMemory.set(payload.n, payload.e);
    if (this.redisService) {
      const remainingSec = Math.max(10, Math.ceil((payload.e - now) / 1000) + 15);
      await this.redisService.set(consumedKey, '1', remainingSec).catch(() => {});
    }

    const normalizedAnswer = String(answer).trim();
    const expectedAnswerHash = this.signValue(
      `${payload.n}:${normalizedAnswer}:${payload.e}:${payload.ip}`,
    );

    if (!this.safeEqual(payload.h, expectedAnswerHash)) {
      return { valid: false, reason: 'Resposta ao desafio incorreta.' };
    }

    return { valid: true };
  }

  /**
   * Utilitário para limpeza de estado em testes automatizados.
   */
  resetMemoryState(): void {
    this.consumedNoncesMemory.clear();
  }
}
