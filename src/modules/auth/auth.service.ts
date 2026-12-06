import {
  Injectable,
  Optional,
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import crypto from 'node:crypto';
import axios from 'axios';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { SmsService } from '../../infra/sms/sms.service.js';
import { EmailService } from '../../infra/email/email.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AntiFraudService } from '../security/anti-fraud.service.js';
import { AuthChallengeService } from '../security/auth-challenge.service.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { TotpUtils } from '../../common/utils/totp.utils.js';
import { RegisterDto } from './dto/register.dto.js';
import { RegisterProviderDto } from './dto/register-provider.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { ActivateAccountDto } from './dto/activate-account.dto.js';
import { ResendActivationCodeDto } from './dto/resend-activation-code.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { Setup2faDto } from './dto/setup-2fa.dto.js';
import { Verify2faDto } from './dto/verify-2fa.dto.js';
import { Verify2faLoginDto } from './dto/verify-2fa-login.dto.js';
import { Disable2faDto } from './dto/disable-2fa.dto.js';
import { GoogleLoginDto } from './dto/google-login.dto.js';
import { Role, UserStatus } from '../../generated/prisma/client.js';
import { AuthTokens, JwtPayload } from '../../common/types/jwt-payload.type.js';
import { env } from '../../config/env.config.js';

interface OtpPayload {
  code: string;
  attempts: number;
  expiresAt?: number;
}

export interface ActiveSessionRecord {
  sessionId: string;
  userId: string;
  refreshToken: string;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  lastActiveAt: string;
}

interface TwoFactorChallenge {
  userId: string;
  method: 'totp' | 'sms';
  code?: string;
  attempts: number;
  expiresAt?: number;
  ipAddress?: string;
  userAgent?: string;
}

export interface SessionMeta {
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly jwtSecret: string;
  private readonly accessExpiration: string;
  private readonly refreshExpiration: string;
  private readonly maxLoginAttempts: number;
  private readonly challengeAfterAttempts: number;
  private readonly progressiveLockoutSeconds: number[];
  private readonly lockoutSeconds: number;
  private readonly otpTtlSeconds: number;
  private readonly otpMaxAttempts: number;
  /** Hash bcrypt gerado dinamicamente em memória (zero hash hardcoded no código-fonte) */
  private dummyPasswordHashPromise?: Promise<string>;

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly smsService: SmsService,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly antiFraudService?: AntiFraudService,
    @Optional() private readonly authChallengeService?: AuthChallengeService,
  ) {
    this.jwtSecret = this.configService.get<string>('JWT_SECRET') || env.JWT_SECRET;
    this.accessExpiration =
      this.configService.get<string>('JWT_ACCESS_EXPIRATION') || '15m';
    this.refreshExpiration =
      this.configService.get<string>('JWT_REFRESH_EXPIRATION') || '7d';

    this.maxLoginAttempts =
      Number(this.configService.get<string>('AUTH_MAX_LOGIN_ATTEMPTS')) ||
      env.AUTH_MAX_LOGIN_ATTEMPTS;
    this.challengeAfterAttempts =
      Number(this.configService.get<string>('AUTH_CHALLENGE_AFTER_ATTEMPTS')) ||
      env.AUTH_CHALLENGE_AFTER_ATTEMPTS;
    const rawSchedule =
      this.configService.get<string>('AUTH_LOCKOUT_SCHEDULE_SECONDS') ||
      env.AUTH_LOCKOUT_SCHEDULE_SECONDS;
    const parsedSchedule = rawSchedule
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    this.progressiveLockoutSeconds =
      parsedSchedule.length > 0 ? parsedSchedule : [900, 1800, 7200, 86400];
    this.lockoutSeconds = this.progressiveLockoutSeconds[0];
    this.otpTtlSeconds =
      Number(this.configService.get<string>('AUTH_OTP_TTL_SECONDS')) ||
      env.AUTH_OTP_TTL_SECONDS;
    this.otpMaxAttempts =
      Number(this.configService.get<string>('AUTH_OTP_MAX_ATTEMPTS')) ||
      env.AUTH_OTP_MAX_ATTEMPTS;
  }

  private getDummyPasswordHash(): Promise<string> {
    if (!this.dummyPasswordHashPromise) {
      this.dummyPasswordHashPromise = CryptoUtils.hashPassword(
        crypto.randomBytes(24).toString('hex'),
      );
    }
    return this.dummyPasswordHashPromise;
  }

  private safeCompareCode(expected: string | undefined, provided: string | undefined): boolean {
    if (!expected || !provided) return false;
    const hashExpected = crypto.createHash('sha256').update(expected.trim()).digest();
    const hashProvided = crypto.createHash('sha256').update(provided.trim()).digest();
    return crypto.timingSafeEqual(hashExpected, hashProvided);
  }

  private getIdentifierHash(rawIdentifier: string): string {
    return crypto
      .createHash('sha256')
      .update(rawIdentifier.trim().toLowerCase())
      .digest('hex')
      .slice(0, 24);
  }

  private computeRemainingOtpTtl(expiresAt?: number): number {
    if (!expiresAt || !Number.isFinite(expiresAt)) {
      return this.otpTtlSeconds;
    }
    return Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000));
  }

  private parseOtpData(raw: unknown): OtpPayload | null {
    if (!raw) return null;
    if (typeof raw === 'object' && raw !== null && 'code' in raw) {
      const obj = raw as { code: unknown; attempts?: unknown; expiresAt?: unknown };
      return {
        code: String(obj.code),
        attempts: Number(obj.attempts) || 0,
        ...(obj.expiresAt ? { expiresAt: Number(obj.expiresAt) } : {}),
      };
    }
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as {
          code?: unknown;
          attempts?: unknown;
          expiresAt?: unknown;
        };
        if (parsed && typeof parsed === 'object' && 'code' in parsed) {
          return {
            code: String(parsed.code),
            attempts: Number(parsed.attempts) || 0,
            ...(parsed.expiresAt ? { expiresAt: Number(parsed.expiresAt) } : {}),
          };
        }
      } catch {
        return { code: raw, attempts: 0 };
      }
      return { code: raw, attempts: 0 };
    }
    return { code: String(raw), attempts: 0 };
  }

  private parseDurationToSeconds(duration: string, fallbackSeconds: number): number {
    const match = /^(\d+)([smhd])$/i.exec(duration.trim());
    if (!match) return fallbackSeconds;
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === 's') return value;
    if (unit === 'm') return value * 60;
    if (unit === 'h') return value * 3600;
    if (unit === 'd') return value * 86400;
    return fallbackSeconds;
  }

  private async revokeUserSessions(userId: string): Promise<void> {
    const revokedAtSeconds = Math.floor(Date.now() / 1000);
    const accessTtl = Math.max(
      this.parseDurationToSeconds(this.accessExpiration, 900),
      900,
    );

    const sessionIds = await this.getSessionIndex(userId);
    const deletePromises = sessionIds.map((sid) =>
      this.redisService.del(`auth:session:${userId}:${sid}`),
    );

    await Promise.all([
      ...deletePromises,
      this.redisService.del(`auth:sessions_index:${userId}`),
      this.redisService.del(`auth:refresh:${userId}`),
      this.redisService.set(`auth:revoked_at:${userId}`, revokedAtSeconds, accessTtl + 60),
    ]);
  }

  private async getSessionIndex(userId: string): Promise<string[]> {
    const raw = await this.redisService.get<string[] | string>(
      `auth:sessions_index:${userId}`,
    );
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        return [];
      }
    }
    return [];
  }

  private async registerSession(
    userId: string,
    sessionId: string,
    refreshToken: string,
    meta?: SessionMeta,
  ): Promise<void> {
    const ttlSeconds = this.parseDurationToSeconds(
      this.refreshExpiration,
      7 * 24 * 60 * 60,
    );
    const nowIso = new Date().toISOString();

    const record: ActiveSessionRecord = {
      sessionId,
      userId,
      refreshToken,
      ipAddress: meta?.ipAddress || 'unknown',
      userAgent: meta?.userAgent || 'unknown',
      createdAt: nowIso,
      lastActiveAt: nowIso,
    };

    const existingIds = await this.getSessionIndex(userId);
    const updatedIds = Array.from(new Set([...existingIds, sessionId])).slice(-20);

    await Promise.all([
      this.redisService.set(`auth:session:${userId}:${sessionId}`, record, ttlSeconds),
      this.redisService.set(`auth:sessions_index:${userId}`, updatedIds, ttlSeconds),
      // Compatibilidade com fluxos que leem a sessão mais recente
      this.redisService.set(`auth:refresh:${userId}`, refreshToken, ttlSeconds),
    ]);
  }

  private async issueSessionTokens(
    user: {
      id: string;
      email: string;
      role: Role;
      name: string;
      profile?: { id: string } | null;
    },
    meta?: SessionMeta,
    existingSessionId?: string,
  ): Promise<{ tokens: AuthTokens; sessionId: string }> {
    const sessionId = existingSessionId || crypto.randomUUID();
    const tokens = await this.generateTokens(
      user.id,
      user.email,
      user.role,
      user.profile?.id,
      user.name,
      sessionId,
    );
    await this.registerSession(user.id, sessionId, tokens.refreshToken, meta);
    return { tokens, sessionId };
  }

  /**
   * Registo de Cliente (Validação antifraude de NIF/BI/email/telefone + perfil + carteira virtual + OTP)
   */
  async register(
    dto: RegisterDto,
    ipAddress?: string,
    deviceFingerprint?: string,
    userAgent?: string,
  ) {
    const validatedIdentity = this.antiFraudService
      ? this.antiFraudService.validateAndPrepareIdentity({
          email: dto.email,
          phone: dto.phone,
          accountType: dto.accountType,
          nif: dto.nif,
          biNumber: dto.biNumber,
        })
      : null;

    const existing = await this.usersService.findByEmail(dto.email);
    if (existing) {
      throw new ConflictException('Já existe uma conta associada a este endereço de email.');
    }

    if (dto.phone) {
      const existingPhone = await this.usersService.findByPhone(dto.phone);
      if (existingPhone) {
        throw new ConflictException('Já existe uma conta associada a este número de telemóvel.');
      }
    }

    if (this.antiFraudService && validatedIdentity) {
      await this.antiFraudService.assertNoDuplicateIdentity({
        validated: validatedIdentity,
        rawEmail: dto.email,
        ipAddress,
        deviceFingerprint: deviceFingerprint || dto.deviceFingerprint,
      });
    }

    const passwordHash = await CryptoUtils.hashPassword(dto.password);

    const user = await this.usersService.create({
      email: dto.email,
      passwordHash,
      name: dto.name,
      phone: dto.phone,
      role: Role.CLIENT,
      status: UserStatus.PENDING_VERIFICATION,
      profileRole: 'client',
      ...(validatedIdentity
        ? {
            accountType: validatedIdentity.accountType,
            identityDocType: validatedIdentity.identityDocType,
            identityDocEncrypted: validatedIdentity.identityDocEncrypted,
            identityDocHash: validatedIdentity.identityDocHash,
            identityDocMasked: validatedIdentity.identityDocMasked,
          }
        : {}),
    });

    if (this.antiFraudService) {
      await this.antiFraudService.recordAndAnalyzeDeviceSignal({
        userId: user.id,
        ipAddress,
        deviceFingerprint: deviceFingerprint || dto.deviceFingerprint,
        userAgent,
        eventType: 'register',
      });
    }

    const otpResult = await this.generateAndSendOtp(
      user.id,
      user.phone,
      user.name,
      user.email,
    );

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_REGISTER_CLIENT',
      entity: 'User',
      entityId: user.id,
      details: {
        email: user.email,
        role: user.role,
        name: user.name,
        phone: user.phone,
        identityDocType: validatedIdentity?.identityDocType || null,
        walletId: user.wallet?.id || user.card?.id || null,
        smsSent: otpResult.sent,
        emailSent: otpResult.emailSent,
      },
      ipAddress,
    });

    const {
      passwordHash: _,
      identityDocEncrypted: _enc,
      identityDocHash: _hash,
      ...safeUser
    } = user as any;
    const wallet = user.wallet || user.card || null;
    return {
      message: otpResult.sent
        ? 'Registo efetuado com sucesso! A sua carteira virtual foi criada automaticamente e enviámos um código de ativação de 6 dígitos por SMS para o seu telemóvel.'
        : 'Registo efetuado com sucesso! A sua carteira virtual foi criada automaticamente. Não foi possível entregar o SMS neste momento — utilize /auth/resend-activation-code para reenviar.',
      requiresActivation: true,
      smsSent: otpResult.sent,
      emailSent: otpResult.emailSent,
      user: safeUser,
      wallet,
    };
  }

  /**
   * Registo de Prestador de Serviços (com validação antifraude de NIF/BI/email/telefone + deteção de dispositivo/IP)
   */
  async registerProvider(
    dto: RegisterProviderDto,
    ipAddress?: string,
    deviceFingerprint?: string,
    userAgent?: string,
  ) {
    const validatedIdentity = this.antiFraudService
      ? this.antiFraudService.validateAndPrepareIdentity({
          email: dto.email,
          phone: dto.phone,
          accountType: dto.accountType,
          nif: dto.nif,
          biNumber: dto.biNumber,
        })
      : null;

    const existing = await this.usersService.findByEmail(dto.email);
    if (existing) {
      throw new ConflictException('Já existe uma conta associada a este endereço de email.');
    }

    const existingPhone = await this.usersService.findByPhone(dto.phone);
    if (existingPhone) {
      throw new ConflictException('Já existe uma conta associada a este número de telemóvel.');
    }

    if (this.antiFraudService && validatedIdentity) {
      await this.antiFraudService.assertNoDuplicateIdentity({
        validated: validatedIdentity,
        rawEmail: dto.email,
        ipAddress,
        deviceFingerprint: deviceFingerprint || dto.deviceFingerprint,
      });
    }

    const passwordHash = await CryptoUtils.hashPassword(dto.password);

    const user = await this.usersService.create({
      email: dto.email,
      passwordHash,
      name: dto.name,
      phone: dto.phone,
      role: Role.PROVIDER,
      status: UserStatus.PENDING_VERIFICATION,
      profileRole: 'professional',
      workArea: dto.workArea,
      bio: dto.bio,
      ...(validatedIdentity
        ? {
            accountType: validatedIdentity.accountType,
            identityDocType: validatedIdentity.identityDocType,
            identityDocEncrypted: validatedIdentity.identityDocEncrypted,
            identityDocHash: validatedIdentity.identityDocHash,
            identityDocMasked: validatedIdentity.identityDocMasked,
          }
        : {}),
    });

    if (this.antiFraudService) {
      await this.antiFraudService.recordAndAnalyzeDeviceSignal({
        userId: user.id,
        ipAddress,
        deviceFingerprint: deviceFingerprint || dto.deviceFingerprint,
        userAgent,
        eventType: 'register',
      });
    }

    const otpResult = await this.generateAndSendOtp(
      user.id,
      user.phone,
      user.name,
      user.email,
    );

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_REGISTER_PROVIDER',
      entity: 'User',
      entityId: user.id,
      details: {
        email: user.email,
        role: user.role,
        name: user.name,
        phone: user.phone,
        workArea: dto.workArea,
        smsSent: otpResult.sent,
        emailSent: otpResult.emailSent,
      },
      ipAddress,
    });

    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = user as any;
    const wallet = user.wallet || user.card || null;
    return {
      message: otpResult.sent
        ? 'Registo de prestador efetuado com sucesso! A sua carteira/cartão virtual foi criado automaticamente e enviámos um código de ativação de 6 dígitos por SMS para o seu telemóvel.'
        : 'Registo de prestador efetuado com sucesso! A sua carteira/cartão virtual foi criado automaticamente. Não foi possível entregar o SMS neste momento — utilize /auth/resend-activation-code para reenviar.',
      requiresActivation: true,
      smsSent: otpResult.sent,
      emailSent: otpResult.emailSent,
      user: safeUser,
      wallet,
    };
  }

  /**
   * Ativação de conta com código OTP de 6 dígitos (SMS/Email)
   */
  async activateAccount(dto: ActivateAccountDto, ipAddress?: string, userAgent?: string) {
    const user = await this.usersService.findByPhoneOrEmail(dto.phoneOrEmail);
    if (!user) {
      // Resposta genérica anti-enumeração (não revela se o telefone/email existe)
      throw new BadRequestException('Código de ativação inválido ou expirado.');
    }

    if (user.status === UserStatus.ACTIVE) {
      return {
        message: 'A sua conta já se encontra ativa. Pode iniciar sessão normalmente.',
        alreadyActive: true,
      };
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new ForbiddenException('A sua conta está suspensa. Por favor, contacte o suporte.');
    }

    const redisKey = `auth:sms_otp:${user.id}`;
    const rawOtp = await this.redisService.get<OtpPayload | string>(redisKey);
    const otpData = this.parseOtpData(rawOtp);

    if (!otpData || (otpData.expiresAt && otpData.expiresAt <= Date.now())) {
      if (otpData?.expiresAt && otpData.expiresAt <= Date.now()) {
        await this.redisService.del(redisKey);
      }
      throw new BadRequestException('Código de ativação inválido ou expirado.');
    }

    if (!this.safeCompareCode(otpData.code, dto.code)) {
      otpData.attempts = (otpData.attempts || 0) + 1;
      if (otpData.attempts >= this.otpMaxAttempts) {
        await this.redisService.del(redisKey);
        this.logger.warn(
          `[SECURITY] Excedido o número máximo de tentativas de código OTP para o utilizador ${user.id} | IP: ${ipAddress || 'unknown'}`,
        );
        throw new BadRequestException(
          'Excedeu o número máximo de tentativas inválidas. O código foi invalidado. Por favor, solicite o reenvio de um novo código.',
        );
      }
      // Preserva TTL original (nunca estende expiração do OTP em tentativas falhadas)
      await this.redisService.set(
        redisKey,
        otpData,
        this.computeRemainingOtpTtl(otpData.expiresAt),
      );
      throw new BadRequestException('Código de ativação inválido ou expirado.');
    }

    await this.redisService.del(redisKey);

    const activatedUser = await this.usersService.activateUser(user.id);
    const { tokens, sessionId } = await this.issueSessionTokens(
      {
        id: activatedUser.id,
        email: activatedUser.email,
        role: activatedUser.role,
        name: activatedUser.name,
        profile: user.profile,
      },
      { ipAddress, userAgent },
    );

    await this.auditService.log({
      userId: activatedUser.id,
      action: 'AUTH_ACCOUNT_ACTIVATED_BY_SMS',
      entity: 'User',
      entityId: activatedUser.id,
      details: {
        email: activatedUser.email,
        phone: activatedUser.phone,
        role: activatedUser.role,
        sessionId,
      },
      ipAddress,
    });

    if (activatedUser.email && this.emailService?.sendWelcomeEmail) {
      this.emailService
        .sendWelcomeEmail(activatedUser.email, activatedUser.name, activatedUser.role)
        .catch(() => {});
    }

    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = { ...user, status: UserStatus.ACTIVE } as any;
    return {
      message: 'Conta ativada com sucesso! A sua sessão foi iniciada.',
      user: safeUser,
      tokens,
      sessionId,
    };
  }

  /**
   * Reenvio de código de ativação por SMS e Email
   */
  async resendActivationCode(dto: ResendActivationCodeDto, ipAddress?: string) {
    const user = await this.usersService.findByPhoneOrEmail(dto.phoneOrEmail);
    if (!user) {
      throw new NotFoundException('Utilizador não encontrado com o telefone ou email informado.');
    }

    if (user.status === UserStatus.ACTIVE) {
      throw new BadRequestException('A sua conta já se encontra ativa.');
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new ForbiddenException('A sua conta está suspensa. Por favor, contacte o suporte.');
    }

    if (!user.phone && !user.email) {
      throw new BadRequestException(
        'Este utilizador não possui telefone ou email associado para receber o código.',
      );
    }

    const cooldownKey = `auth:sms_cooldown:${user.id}`;
    const inCooldown = await this.redisService.get(cooldownKey);
    if (inCooldown) {
      throw new BadRequestException(
        'Por favor, aguarde 60 segundos antes de solicitar um novo código de ativação.',
      );
    }

    const otpResult = await this.generateAndSendOtp(
      user.id,
      user.phone,
      user.name,
      user.email,
    );

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_RESEND_SMS_ACTIVATION',
      entity: 'User',
      entityId: user.id,
      details: {
        phone: user.phone,
        email: user.email,
        smsSent: otpResult.sent,
        emailSent: otpResult.emailSent,
      },
      ipAddress,
    });

    return {
      message: otpResult.sent
        ? 'Novo código de ativação de 6 dígitos enviado por SMS com sucesso.'
        : 'Novo código gerado, mas houve falha temporária no envio do SMS. Verifique o seu email ou tente novamente.',
      smsSent: otpResult.sent,
      emailSent: otpResult.emailSent,
      phone: user.phone,
    };
  }

  private async generateAndSendOtp(
    userId: string,
    phone?: string | null,
    name?: string,
    email?: string | null,
  ): Promise<{ code: string; sent: boolean; emailSent: boolean }> {
    const code = crypto.randomInt(100000, 1000000).toString();
    const redisKey = `auth:sms_otp:${userId}`;
    await this.redisService.set(
      redisKey,
      {
        code,
        attempts: 0,
        expiresAt: Date.now() + this.otpTtlSeconds * 1000,
      },
      this.otpTtlSeconds,
    );

    let sent = false;
    if (phone) {
      const smsResult = await this.smsService.sendActivationCode(phone, code, name);
      sent = Boolean(smsResult);
    }

    let emailSent = false;
    if (email && this.emailService) {
      emailSent = Boolean(
        await this.emailService.sendVerificationOtp(email, code, name),
      );
    }

    if (sent || emailSent) {
      await this.redisService.set(`auth:sms_cooldown:${userId}`, '1', 60);
    }

    return { code, sent, emailSent };
  }

  /**
   * Emite um desafio anti-bot interno (CAPTCHA aritmético assinado por HMAC-SHA256)
   */
  async issueAuthChallenge(ipAddress?: string, identifier?: string) {
    if (!this.authChallengeService) {
      throw new BadRequestException('Serviço de desafio anti-bot indisponível.');
    }
    return this.authChallengeService.issueChallenge({ ip: ipAddress, identifier });
  }

  /**
   * Autenticação / Login com Email OU Telefone + Password, Bloqueio Progressivo,
   * Desafio Anti-Bot (CAPTCHA interno) após 3 falhas, Anti-Enumeração (tempo constante) e 2FA
   */
  async login(
    dto: LoginDto,
    ipAddress?: string,
    userAgent?: string,
    deviceFingerprint?: string,
    challengeTokenHeader?: string,
    challengeAnswerHeader?: string,
  ) {
    const rawIdentifier = (dto.phoneOrEmail || dto.identifier || dto.email || '').trim();
    if (!rawIdentifier) {
      throw new BadRequestException('Informe o endereço de email ou número de telemóvel.');
    }

    const identifierHash = this.getIdentifierHash(rawIdentifier);
    const challengeHitsKey = `auth:login_challenge_hits:${identifierHash}`;

    // 0. Exigir desafio anti-bot interno após múltiplas tentativas falhadas (>= 3)
    if (this.authChallengeService) {
      const recentFailedHits = Number(
        (await this.redisService.get<number | string>(challengeHitsKey)) || 0,
      );
      if (recentFailedHits >= this.challengeAfterAttempts) {
        const providedToken = dto.challengeToken || challengeTokenHeader;
        const providedAnswer = dto.challengeAnswer || challengeAnswerHeader;
        const verification = await this.authChallengeService.verifyChallenge(
          providedToken,
          providedAnswer,
          { ip: ipAddress },
        );
        if (!verification.valid) {
          const nextChallenge = await this.authChallengeService.issueChallenge({
            ip: ipAddress,
            identifier: rawIdentifier,
          });
          throw new HttpException(
            {
              statusCode: HttpStatus.PRECONDITION_REQUIRED,
              code: 'AUTH_CHALLENGE_REQUIRED',
              message:
                verification.reason ||
                'Verificação adicional anti-bot obrigatória devido a múltiplas tentativas falhadas.',
              challenge: nextChallenge,
            },
            HttpStatus.PRECONDITION_REQUIRED,
          );
        }
      }
    }

    const user = rawIdentifier.includes('@')
      ? await this.usersService.findByEmail(rawIdentifier)
      : await this.usersService.findByPhoneOrEmail(rawIdentifier);

    if (!user || (user as any).deletedAt) {
      // Equalização de tempo (anti-timing attack / anti-enumeração de utilizadores)
      const dummyHash = await this.getDummyPasswordHash();
      await CryptoUtils.comparePassword(dto.password, dummyHash);
      if (this.authChallengeService) {
        const prevHits = Number(
          (await this.redisService.get<number | string>(challengeHitsKey)) || 0,
        );
        await this.redisService.set(challengeHitsKey, prevHits + 1, 900);
      }
      await this.auditService.log({
        action: 'AUTH_LOGIN_FAILED',
        entity: 'User',
        details: { identifier: rawIdentifier, reason: 'Credenciais inválidas' },
        ipAddress,
      });
      throw new UnauthorizedException('Credenciais de acesso inválidas.');
    }

    // 1. Verificar bloqueio progressivo temporário por excesso de tentativas falhadas (Account Lockout)
    const lockKey = `auth:account_locked:${user.id}`;
    const lockedUntil = await this.redisService.get<number | string>(lockKey);
    if (lockedUntil) {
      const remainingSec = Math.max(
        1,
        Math.ceil((Number(lockedUntil) - Date.now()) / 1000),
      );
      const remainingMin = Math.max(1, Math.ceil(remainingSec / 60));
      throw new HttpException(
        {
          statusCode: HttpStatus.LOCKED,
          code: 'ACCOUNT_TEMP_LOCKED',
          retryAfterSeconds: remainingSec,
          message: `Conta temporariamente bloqueada devido a múltiplas tentativas falhadas. Tente novamente em aproximadamente ${remainingMin} minuto(s).`,
        },
        HttpStatus.LOCKED,
      );
    }

    // 2. Validar palavra-passe
    const isPasswordValid = await CryptoUtils.comparePassword(
      dto.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      const attemptsKey = `auth:login_attempts:${user.id}`;
      const lockLevelKey = `auth:login_lock_level:${user.id}`;
      const prevAttempts = Number(
        (await this.redisService.get<number | string>(attemptsKey)) || 0,
      );
      const nextAttempts = prevAttempts + 1;

      if (this.authChallengeService) {
        const prevHits = Number(
          (await this.redisService.get<number | string>(challengeHitsKey)) || 0,
        );
        await this.redisService.set(challengeHitsKey, prevHits + 1, 900);
      }

      if (nextAttempts >= this.maxLoginAttempts) {
        const prevLockLevel = Number(
          (await this.redisService.get<number | string>(lockLevelKey)) || 0,
        );
        const nextLockLevel = prevLockLevel + 1;
        const scheduleIdx = Math.min(
          nextLockLevel - 1,
          this.progressiveLockoutSeconds.length - 1,
        );
        const lockoutSeconds = this.progressiveLockoutSeconds[scheduleIdx];
        const lockoutMinutes = Math.ceil(lockoutSeconds / 60);
        const lockExpiresAt = Date.now() + lockoutSeconds * 1000;

        await Promise.all([
          this.redisService.set(lockKey, lockExpiresAt, lockoutSeconds),
          this.redisService.set(lockLevelKey, nextLockLevel, 24 * 60 * 60),
          this.redisService.del(attemptsKey),
        ]);

        this.logger.warn(
          `[SECURITY] Conta ${user.id} (${user.email}) bloqueada progressivamente (nível ${nextLockLevel}) por ${lockoutMinutes} min após ${nextAttempts} falhas de login | IP: ${ipAddress || 'unknown'}`,
        );

        await this.auditService.log({
          userId: user.id,
          action: 'AUTH_ACCOUNT_TEMP_LOCKED',
          entity: 'User',
          entityId: user.id,
          details: {
            attempts: nextAttempts,
            lockLevel: nextLockLevel,
            lockoutSeconds,
          },
          ipAddress,
        });

        throw new HttpException(
          {
            statusCode: HttpStatus.LOCKED,
            code: 'ACCOUNT_TEMP_LOCKED',
            lockLevel: nextLockLevel,
            retryAfterSeconds: lockoutSeconds,
            message: `Conta temporariamente bloqueada por ${lockoutMinutes} minuto(s) devido a demasiadas tentativas de login falhadas.`,
          },
          HttpStatus.LOCKED,
        );
      }

      await this.redisService.set(attemptsKey, nextAttempts, this.lockoutSeconds);

      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_LOGIN_FAILED',
        entity: 'User',
        entityId: user.id,
        details: {
          identifier: rawIdentifier,
          reason: 'Credenciais inválidas',
          attempt: nextAttempts,
        },
        ipAddress,
      });
      throw new UnauthorizedException('Credenciais de acesso inválidas.');
    }

    // Limpa contadores de tentativas, nível de lockout progressivo e desafio anti-bot após credenciais válidas
    await Promise.all([
      this.redisService.del(`auth:login_attempts:${user.id}`),
      this.redisService.del(`auth:login_lock_level:${user.id}`),
      this.redisService.del(challengeHitsKey),
    ]);

    // 3. Validar estado da conta
    if (user.status === UserStatus.PENDING_VERIFICATION) {
      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_LOGIN_BLOCKED',
        entity: 'User',
        entityId: user.id,
        details: { identifier: rawIdentifier, status: user.status },
        ipAddress,
      });
      throw new ForbiddenException(
        'A sua conta está pendente de ativação por SMS. Por favor, confirme o código de 6 dígitos enviado para o seu telemóvel.',
      );
    }

    if (user.status === UserStatus.SUSPENDED) {
      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_LOGIN_BLOCKED',
        entity: 'User',
        entityId: user.id,
        details: { identifier: rawIdentifier, status: user.status },
        ipAddress,
      });
      throw new ForbiddenException('A sua conta foi suspensa. Por favor, contacte o suporte.');
    }

    if (user.status === UserStatus.INACTIVE) {
      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_LOGIN_BLOCKED',
        entity: 'User',
        entityId: user.id,
        details: { identifier: rawIdentifier, status: user.status },
        ipAddress,
      });
      throw new ForbiddenException('A sua conta encontra-se inativa.');
    }

    // 4. Fluxo 2FA opcional (se ativo na conta do utilizador)
    if ((user as any).twoFactorEnabled) {
      const method: 'totp' | 'sms' =
        (user as any).twoFactorMethod === 'sms' ? 'sms' : 'totp';
      const challengeToken = `ch_${crypto.randomBytes(24).toString('hex')}`;
      const challenge: TwoFactorChallenge = {
        userId: user.id,
        method,
        attempts: 0,
        expiresAt: Date.now() + this.otpTtlSeconds * 1000,
        ipAddress,
        userAgent,
      };

      if (method === 'sms') {
        const otpCode = crypto.randomInt(100000, 1000000).toString();
        challenge.code = otpCode;
        if (user.phone) {
          await this.smsService.sendSms(
            user.phone,
            `[Autonomous] O seu codigo 2FA de acesso e: ${otpCode}. Valido por 5 minutos.`,
          );
        }
        if (user.email && this.emailService) {
          await this.emailService.sendTwoFactorOtp(user.email, otpCode, user.name);
        }
      }

      await this.redisService.set(
        `auth:2fa_challenge:${challengeToken}`,
        challenge,
        this.otpTtlSeconds,
      );

      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_2FA_CHALLENGE_ISSUED',
        entity: 'Session',
        details: { method },
        ipAddress,
      });

      return {
        message:
          method === 'totp'
            ? 'Introduza o código de 6 dígitos da sua app autenticadora para concluir o login.'
            : 'Enviámos um código 2FA de 6 dígitos para o seu telemóvel/email. Introduza-o para concluir o login.',
        requiresTwoFactor: true,
        method,
        challengeToken,
      };
    }

    const { tokens, sessionId } = await this.issueSessionTokens(user, {
      ipAddress,
      userAgent,
    });

    if (this.antiFraudService) {
      await this.antiFraudService.recordAndAnalyzeDeviceSignal({
        userId: user.id,
        ipAddress,
        deviceFingerprint,
        userAgent,
        eventType: 'login',
      });
    }

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_LOGIN_SUCCESS',
      entity: 'User',
      entityId: user.id,
      details: { email: user.email, role: user.role, sessionId },
      ipAddress,
    });

    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: _enc,
      identityDocHash: _hash,
      ...safeUser
    } = user as any;
    return {
      message: 'Autenticação bem-sucedida.',
      user: safeUser,
      tokens,
      sessionId,
    };
  }

  /**
   * 2FA: Concluir login validando challengeToken + código de 6 dígitos
   */
  async verifyTwoFactorLogin(dto: Verify2faLoginDto, ipAddress?: string, userAgent?: string) {
    const key = `auth:2fa_challenge:${dto.challengeToken}`;
    const challenge = await this.redisService.get<TwoFactorChallenge>(key);
    if (
      !challenge ||
      typeof challenge !== 'object' ||
      !challenge.userId ||
      (challenge.expiresAt && challenge.expiresAt <= Date.now())
    ) {
      if (challenge?.expiresAt && challenge.expiresAt <= Date.now()) {
        await this.redisService.del(key);
      }
      throw new UnauthorizedException('Desafio 2FA inválido ou expirado. Faça login novamente.');
    }

    const user = await this.usersService.findById(challenge.userId);
    if (!user || user.status !== UserStatus.ACTIVE) {
      await this.redisService.del(key);
      throw new UnauthorizedException('Utilizador indisponível.');
    }

    let valid = false;
    if (challenge.method === 'totp') {
      const secret = (user as any).twoFactorSecret;
      valid = Boolean(secret && TotpUtils.verifyCode(secret, dto.code));
    } else {
      valid = this.safeCompareCode(challenge.code, dto.code);
    }

    if (!valid) {
      challenge.attempts = (challenge.attempts || 0) + 1;
      if (challenge.attempts >= this.otpMaxAttempts) {
        await this.redisService.del(key);
        this.logger.warn(
          `[SECURITY] Brute-force 2FA bloqueado: desafio queimado após ${challenge.attempts} tentativas | user=${user.id} | IP=${ipAddress || 'unknown'}`,
        );
        throw new UnauthorizedException(
          'Excedeu o limite de tentativas 2FA. Inicie o login novamente.',
        );
      }
      // Mantém TTL restante original (não renova janela de 5 min em falhas)
      await this.redisService.set(
        key,
        challenge,
        this.computeRemainingOtpTtl(challenge.expiresAt),
      );
      throw new BadRequestException('Código 2FA incorreto.');
    }

    await this.redisService.del(key);

    const { tokens, sessionId } = await this.issueSessionTokens(user, {
      ipAddress: ipAddress || challenge.ipAddress,
      userAgent: userAgent || challenge.userAgent,
    });

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_2FA_LOGIN_SUCCESS',
      entity: 'Session',
      details: { method: challenge.method, sessionId },
      ipAddress,
    });

    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = user as any;
    return {
      message: 'Autenticação em dois factores concluída com sucesso.',
      user: safeUser,
      tokens,
      sessionId,
    };
  }

  /**
   * 2FA: Iniciar configuração (TOTP Authenticator ou SMS)
   */
  async setupTwoFactor(userId: string, dto: Setup2faDto, ipAddress?: string) {
    const user = await this.usersService.findById(userId);
    const method = dto.method || 'totp';

    if (method === 'sms') {
      if (!user.phone) {
        throw new BadRequestException(
          'Adicione um número de telemóvel ao seu perfil antes de ativar 2FA por SMS.',
        );
      }
      const code = crypto.randomInt(100000, 1000000).toString();
      await this.redisService.set(
        `auth:2fa_setup:${userId}`,
        {
          method: 'sms',
          code,
          attempts: 0,
          expiresAt: Date.now() + this.otpTtlSeconds * 1000,
        },
        this.otpTtlSeconds,
      );
      await this.smsService.sendSms(
        user.phone,
        `[Autonomous] Codigo para ativar 2FA na sua conta: ${code}. Valido por 5 minutos.`,
      );

      await this.auditService.log({
        userId,
        action: 'AUTH_2FA_SETUP_INITIATED',
        entity: 'User',
        entityId: userId,
        details: { method: 'sms' },
        ipAddress,
      });

      return {
        method: 'sms',
        message:
          'Código de confirmação enviado por SMS. Chame /auth/2fa/verify-setup com o código para concluir a ativação.',
      };
    }

    const secret = TotpUtils.generateSecret();
    const otpauthUrl = TotpUtils.buildOtpAuthUri(user.email, secret, 'Autonomous');

    await this.redisService.set(
      `auth:2fa_setup:${userId}`,
      {
        method: 'totp',
        secret,
        attempts: 0,
        expiresAt: Date.now() + this.otpTtlSeconds * 1000,
      },
      this.otpTtlSeconds,
    );

    await this.auditService.log({
      userId,
      action: 'AUTH_2FA_SETUP_INITIATED',
      entity: 'User',
      entityId: userId,
      details: { method: 'totp' },
      ipAddress,
    });

    return {
      method: 'totp',
      secret,
      otpauthUrl,
      message:
        'Digitalize o QR Code (otpauthUrl) no Google Authenticator/Authy e confirme com /auth/2fa/verify-setup.',
    };
  }

  /**
   * 2FA: Confirmar e ativar 2FA na conta
   */
  async verifyTwoFactorSetup(userId: string, dto: Verify2faDto, ipAddress?: string) {
    const setupKey = `auth:2fa_setup:${userId}`;
    const pending = await this.redisService.get<{
      method: 'totp' | 'sms';
      secret?: string;
      code?: string;
      attempts?: number;
      expiresAt?: number;
    }>(setupKey);

    if (!pending || (pending.expiresAt && pending.expiresAt <= Date.now())) {
      if (pending?.expiresAt && pending.expiresAt <= Date.now()) {
        await this.redisService.del(setupKey);
      }
      throw new BadRequestException(
        'Nenhuma configuração 2FA pendente encontrada ou expirada. Inicie novamente em /auth/2fa/setup.',
      );
    }

    const isValid =
      pending.method === 'totp'
        ? Boolean(pending.secret && TotpUtils.verifyCode(pending.secret, dto.code))
        : this.safeCompareCode(pending.code, dto.code);

    if (!isValid) {
      const nextAttempts = (pending.attempts || 0) + 1;
      if (nextAttempts >= this.otpMaxAttempts) {
        await this.redisService.del(setupKey);
        this.logger.warn(
          `[SECURITY] Brute-force em 2FA setup bloqueado: desafio queimado após ${nextAttempts} tentativas | user=${userId} | IP=${ipAddress || 'unknown'}`,
        );
        throw new BadRequestException(
          'Excedeu o limite de tentativas 2FA. Inicie novamente a configuração em /auth/2fa/setup.',
        );
      }
      await this.redisService.set(
        setupKey,
        { ...pending, attempts: nextAttempts },
        this.computeRemainingOtpTtl(pending.expiresAt),
      );
      throw new BadRequestException('Código 2FA inválido.');
    }

    await this.usersService.updateTwoFactor(userId, {
      twoFactorEnabled: true,
      twoFactorMethod: pending.method,
      twoFactorSecret: pending.method === 'totp' ? pending.secret || null : null,
    });
    await this.redisService.del(`auth:2fa_setup:${userId}`);

    await this.auditService.log({
      userId,
      action: 'AUTH_2FA_ENABLED',
      entity: 'User',
      entityId: userId,
      details: { method: pending.method },
      ipAddress,
    });

    return {
      message: `Autenticação de dois factores (${pending.method.toUpperCase()}) ativada com sucesso.`,
      twoFactorEnabled: true,
      method: pending.method,
    };
  }

  /**
   * 2FA: Desativar 2FA da conta
   */
  async disableTwoFactor(userId: string, dto: Disable2faDto, ipAddress?: string) {
    const user = await this.usersService.findById(userId);
    const validPass = await CryptoUtils.comparePassword(dto.password, user.passwordHash);
    if (!validPass) {
      throw new UnauthorizedException('Palavra-passe incorreta.');
    }

    if ((user as any).twoFactorMethod === 'totp' && (user as any).twoFactorSecret) {
      if (!dto.code || !TotpUtils.verifyCode((user as any).twoFactorSecret, dto.code)) {
        throw new BadRequestException(
          'Forneça um código TOTP válido da sua aplicação autenticadora para desativar o 2FA.',
        );
      }
    }

    await this.usersService.updateTwoFactor(userId, {
      twoFactorEnabled: false,
      twoFactorMethod: null,
      twoFactorSecret: null,
    });

    await this.auditService.log({
      userId,
      action: 'AUTH_2FA_DISABLED',
      entity: 'User',
      entityId: userId,
      ipAddress,
    });

    return {
      message: 'Autenticação de dois factores desativada com sucesso.',
      twoFactorEnabled: false,
    };
  }

  /**
   * Login Social (Google) — Valida Google ID Token, vincula ou cria conta CLIENT + carteira virtual
   */
  async loginWithGoogle(dto: GoogleLoginDto, ipAddress?: string, userAgent?: string) {
    let googleData: {
      sub: string;
      email: string;
      email_verified?: string | boolean;
      name?: string;
      picture?: string;
      aud?: string;
    };

    try {
      const response = await axios.get('https://oauth2.googleapis.com/tokeninfo', {
        params: { id_token: dto.idToken },
        timeout: 8000,
      });
      googleData = response.data;
    } catch {
      throw new UnauthorizedException('Token Google inválido ou expirado.');
    }

    if (!googleData?.sub || !googleData?.email) {
      throw new UnauthorizedException('Dados do token Google incompletos.');
    }

    const emailVerified =
      googleData.email_verified === true || googleData.email_verified === 'true';
    if (!emailVerified) {
      throw new UnauthorizedException('O endereço de email Google não está verificado.');
    }

    const configuredClientId =
      this.configService.get<string>('GOOGLE_CLIENT_ID') || env.GOOGLE_CLIENT_ID;
    if (configuredClientId && googleData.aud !== configuredClientId) {
      throw new UnauthorizedException('Google ID Token emitido para outro aplicativo.');
    }

    let user = await this.usersService.findByGoogleId(googleData.sub);
    let isNewUser = false;

    if (!user) {
      const existingByEmail = await this.usersService.findByEmail(googleData.email);
      if (existingByEmail) {
        if ((existingByEmail as any).deletedAt) {
          throw new ForbiddenException('Esta conta foi removida.');
        }
        await this.usersService.linkGoogleAccount(existingByEmail.id, googleData.sub);
        user = existingByEmail;
      } else {
        const randomPasswordHash = await CryptoUtils.hashPassword(
          crypto.randomBytes(32).toString('hex'),
        );
        user = await this.usersService.create({
          email: googleData.email,
          passwordHash: randomPasswordHash,
          name: googleData.name || googleData.email.split('@')[0],
          role: Role.CLIENT,
          status: UserStatus.ACTIVE,
          profileRole: 'client',
          avatarUrl: googleData.picture,
          googleId: googleData.sub,
        });
        isNewUser = true;
      }
    }

    if (user.status === UserStatus.SUSPENDED || user.status === UserStatus.INACTIVE) {
      throw new ForbiddenException('A sua conta encontra-se suspensa ou inativa.');
    }

    const { tokens, sessionId } = await this.issueSessionTokens(user, {
      ipAddress,
      userAgent,
    });

    await this.auditService.log({
      userId: user.id,
      action: isNewUser ? 'AUTH_GOOGLE_REGISTER_CLIENT' : 'AUTH_GOOGLE_LOGIN',
      entity: 'User',
      entityId: user.id,
      details: { email: user.email, isNewUser, sessionId },
      ipAddress,
    });

    const {
      passwordHash: _,
      twoFactorSecret: __,
      identityDocEncrypted: ___,
      identityDocHash: ____,
      ...safeUser
    } = user as any;
    return {
      message: isNewUser
        ? 'Conta criada e autenticada com Google com sucesso (carteira virtual vinculada).'
        : 'Autenticação com Google bem-sucedida.',
      isNewUser,
      user: safeUser,
      wallet: user.wallet || user.card || null,
      tokens,
      sessionId,
    };
  }

  /**
   * Listar sessões ativas do utilizador autenticado
   */
  async listActiveSessions(userId: string, currentSessionId?: string) {
    const sessionIds = await this.getSessionIndex(userId);
    const activeSessions: Array<{
      sessionId: string;
      ipAddress: string;
      userAgent: string;
      createdAt: string;
      lastActiveAt: string;
      isCurrent: boolean;
    }> = [];
    const validIds: string[] = [];

    for (const sid of sessionIds) {
      const record = await this.redisService.get<ActiveSessionRecord>(
        `auth:session:${userId}:${sid}`,
      );
      if (record && typeof record === 'object' && record.sessionId) {
        validIds.push(sid);
        activeSessions.push({
          sessionId: record.sessionId,
          ipAddress: record.ipAddress,
          userAgent: record.userAgent,
          createdAt: record.createdAt,
          lastActiveAt: record.lastActiveAt,
          isCurrent: Boolean(currentSessionId && record.sessionId === currentSessionId),
        });
      }
    }

    if (validIds.length !== sessionIds.length) {
      const ttl = this.parseDurationToSeconds(this.refreshExpiration, 7 * 86400);
      await this.redisService.set(`auth:sessions_index:${userId}`, validIds, ttl);
    }

    return {
      total: activeSessions.length,
      sessions: activeSessions,
    };
  }

  /**
   * Encerrar remotamente uma sessão específica
   */
  async revokeRemoteSession(
    userId: string,
    targetSessionId: string,
    ipAddress?: string,
  ) {
    const record = await this.redisService.get<ActiveSessionRecord>(
      `auth:session:${userId}:${targetSessionId}`,
    );
    if (!record) {
      throw new NotFoundException('Sessão ativa não encontrada.');
    }

    const accessTtl = Math.max(
      this.parseDurationToSeconds(this.accessExpiration, 900),
      900,
    );
    const existingIds = await this.getSessionIndex(userId);
    const remainingIds = existingIds.filter((id) => id !== targetSessionId);

    await Promise.all([
      this.redisService.del(`auth:session:${userId}:${targetSessionId}`),
      this.redisService.set(`auth:session_revoked:${targetSessionId}`, '1', accessTtl + 60),
      this.redisService.set(
        `auth:sessions_index:${userId}`,
        remainingIds,
        this.parseDurationToSeconds(this.refreshExpiration, 7 * 86400),
      ),
    ]);

    await this.auditService.log({
      userId,
      action: 'AUTH_REMOTE_SESSION_REVOKED',
      entity: 'Session',
      entityId: targetSessionId,
      ipAddress,
    });

    return {
      message: 'Sessão remota encerrada com sucesso.',
      revokedSessionId: targetSessionId,
    };
  }

  /**
   * Encerrar todas as sessões remotas (mantendo opcionalmente a sessão atual)
   */
  async revokeAllSessions(
    userId: string,
    currentSessionId?: string,
    includeCurrent = false,
    ipAddress?: string,
  ) {
    if (includeCurrent || !currentSessionId) {
      await this.revokeUserSessions(userId);
      await this.auditService.log({
        userId,
        action: 'AUTH_ALL_SESSIONS_REVOKED',
        entity: 'Session',
        ipAddress,
      });
      return { message: 'Todas as sessões foram encerradas com sucesso.' };
    }

    const sessionIds = await this.getSessionIndex(userId);
    const toRevoke = sessionIds.filter((id) => id !== currentSessionId);
    const accessTtl = Math.max(
      this.parseDurationToSeconds(this.accessExpiration, 900),
      900,
    );

    await Promise.all([
      ...toRevoke.flatMap((sid) => [
        this.redisService.del(`auth:session:${userId}:${sid}`),
        this.redisService.set(`auth:session_revoked:${sid}`, '1', accessTtl + 60),
      ]),
      this.redisService.set(
        `auth:sessions_index:${userId}`,
        [currentSessionId],
        this.parseDurationToSeconds(this.refreshExpiration, 7 * 86400),
      ),
    ]);

    await this.auditService.log({
      userId,
      action: 'AUTH_OTHER_SESSIONS_REVOKED',
      entity: 'Session',
      details: { revokedCount: toRevoke.length },
      ipAddress,
    });

    return {
      message: `${toRevoke.length} sessão(ões) remota(s) encerrada(s) com sucesso.`,
      revokedCount: toRevoke.length,
    };
  }

  /**
   * Renovação de sessão através de Refresh Token com rotação (suporta multi-sessão)
   */
  async refreshToken(
    tokenOrDto: string | RefreshTokenDto,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const rawToken =
      typeof tokenOrDto === 'string' ? tokenOrDto : tokenOrDto?.refreshToken;

    if (!rawToken) {
      throw new UnauthorizedException('Refresh token não fornecido.');
    }

    let payload: JwtPayload;

    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(rawToken, {
        secret: this.jwtSecret,
      });
    } catch {
      throw new UnauthorizedException('Sessão expirada ou refresh token inválido.');
    }

    if (payload.tokenType === 'access') {
      throw new UnauthorizedException(
        'Token inválido: forneça um Refresh Token e não um Access Token.',
      );
    }

    // Validação por sessão individual (se sid presente) ou chave legacy auth:refresh:{sub}
    let validStored = false;
    if (payload.sid) {
      const session = await this.redisService.get<ActiveSessionRecord>(
        `auth:session:${payload.sub}:${payload.sid}`,
      );
      if (session && session.refreshToken === rawToken) {
        validStored = true;
      }
    }

    if (!validStored) {
      const legacyToken = await this.redisService.get<string>(
        `auth:refresh:${payload.sub}`,
      );
      if (legacyToken && legacyToken === rawToken) {
        validStored = true;
      }
    }

    if (!validStored) {
      this.logger.warn(
        `Tentativa de reutilização ou token revogado para o utilizador ${payload.sub}`,
      );
      await this.auditService.log({
        userId: payload.sub,
        action: 'AUTH_REFRESH_TOKEN_REUSE_DETECTED',
        entity: 'Session',
        details: { sub: payload.sub, email: payload.email, sid: payload.sid },
        ipAddress,
      });
      throw new UnauthorizedException('Refresh token revogado ou sessão expirada.');
    }

    const user = await this.usersService.findById(payload.sub);
    if (!user || user.status !== UserStatus.ACTIVE || (user as any).deletedAt) {
      throw new UnauthorizedException('Utilizador não disponível ou conta inativa.');
    }

    const { tokens: newTokens, sessionId } = await this.issueSessionTokens(
      user,
      { ipAddress, userAgent },
      payload.sid,
    );

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_TOKEN_REFRESH',
      entity: 'Session',
      details: { sessionId },
      ipAddress,
    });

    return {
      message: 'Tokens renovados com sucesso.',
      tokens: newTokens,
      accessToken: newTokens.accessToken,
      refreshToken: newTokens.refreshToken,
      expiresIn: newTokens.expiresIn,
      tokenType: newTokens.tokenType,
      sessionId,
    };
  }

  /**
   * Logout e invalidação imediata da sessão
   */
  async logout(userId: string, ipAddress?: string, sessionId?: string) {
    if (sessionId) {
      const existingIds = await this.getSessionIndex(userId);
      const remainingIds = existingIds.filter((id) => id !== sessionId);
      const accessTtl = Math.max(
        this.parseDurationToSeconds(this.accessExpiration, 900),
        900,
      );
      await Promise.all([
        this.redisService.del(`auth:session:${userId}:${sessionId}`),
        this.redisService.del(`auth:refresh:${userId}`),
        this.redisService.set(`auth:session_revoked:${sessionId}`, '1', accessTtl + 60),
        this.redisService.set(
          `auth:sessions_index:${userId}`,
          remainingIds,
          this.parseDurationToSeconds(this.refreshExpiration, 7 * 86400),
        ),
      ]);
    } else {
      await this.revokeUserSessions(userId);
    }

    await this.auditService.log({
      userId,
      action: 'AUTH_LOGOUT',
      entity: 'Session',
      details: { sessionId: sessionId || 'all' },
      ipAddress,
    });

    return {
      message: 'Sessão terminada com sucesso.',
    };
  }

  /**
   * Inicia recuperação de palavra-passe enviando código OTP de 6 dígitos (SMS + Email)
   */
  async forgotPassword(dto: ForgotPasswordDto, ipAddress?: string) {
    const user = await this.usersService.findByEmail(dto.email);
    const genericResponse = {
      message:
        'Se existir uma conta associada a este email, enviámos um código de verificação de 6 dígitos por SMS/Email para redefinir a palavra-passe.',
    };

    if (!user || (user as any).deletedAt) {
      await this.auditService.log({
        action: 'AUTH_FORGOT_PASSWORD_EMAIL_NOT_FOUND',
        entity: 'User',
        details: { email: dto.email },
        ipAddress,
      });
      return genericResponse;
    }

    if (user.status === UserStatus.SUSPENDED) {
      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_FORGOT_PASSWORD_BLOCKED',
        entity: 'User',
        entityId: user.id,
        details: { email: user.email, status: user.status },
        ipAddress,
      });
      // Resposta idêntica anti-enumeração: não revela existência nem estado suspenso
      return genericResponse;
    }

    if (!user.phone && !user.email) {
      return genericResponse;
    }

    const cooldownKey = `auth:reset_cooldown:${user.id}`;
    const inCooldown = await this.redisService.get(cooldownKey);
    if (inCooldown) {
      // Resposta idêntica anti-enumeração mesmo durante cooldown
      return genericResponse;
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    await this.redisService.set(
      `auth:reset_otp:${user.id}`,
      {
        code,
        attempts: 0,
        expiresAt: Date.now() + this.otpTtlSeconds * 1000,
      },
      this.otpTtlSeconds,
    );

    const smsSent = user.phone
      ? Boolean(await this.smsService.sendPasswordResetCode(user.phone, code, user.name))
      : false;
    const emailSent =
      user.email && this.emailService
        ? Boolean(await this.emailService.sendPasswordResetOtp(user.email, code, user.name))
        : false;

    if (smsSent || emailSent) {
      await this.redisService.set(cooldownKey, '1', 60);
    }

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_FORGOT_PASSWORD_OTP_SENT',
      entity: 'User',
      entityId: user.id,
      details: { email: user.email, smsSent, emailSent },
      ipAddress,
    });

    return genericResponse;
  }

  /**
   * Redefine a palavra-passe validando o código OTP de 6 dígitos
   */
  async resetPassword(dto: ResetPasswordDto, ipAddress?: string) {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user || (user as any).deletedAt) {
      await this.auditService.log({
        action: 'AUTH_RESET_PASSWORD_FAILED',
        entity: 'User',
        details: { email: dto.email, reason: 'Email não encontrado' },
        ipAddress,
      });
      throw new BadRequestException('Código de verificação inválido ou expirado.');
    }

    if (user.status === UserStatus.SUSPENDED) {
      await this.auditService.log({
        userId: user.id,
        action: 'AUTH_RESET_PASSWORD_BLOCKED',
        entity: 'User',
        entityId: user.id,
        details: { email: dto.email, status: user.status },
        ipAddress,
      });
      throw new ForbiddenException('A sua conta encontra-se suspensa. Por favor, contacte o suporte.');
    }

    const redisKey = `auth:reset_otp:${user.id}`;
    const rawOtp = await this.redisService.get<OtpPayload | string>(redisKey);
    const otpData = this.parseOtpData(rawOtp);

    if (!otpData || (otpData.expiresAt && otpData.expiresAt <= Date.now())) {
      if (otpData?.expiresAt && otpData.expiresAt <= Date.now()) {
        await this.redisService.del(redisKey);
      }
      throw new BadRequestException('Código de verificação inválido ou expirado.');
    }

    if (!this.safeCompareCode(otpData.code, dto.code)) {
      otpData.attempts = (otpData.attempts || 0) + 1;
      if (otpData.attempts >= this.otpMaxAttempts) {
        await this.redisService.del(redisKey);
        this.logger.warn(
          `[SECURITY] Brute-force em reset-password OTP bloqueado: código queimado após ${otpData.attempts} tentativas | user=${user.id} | IP=${ipAddress || 'unknown'}`,
        );
        throw new BadRequestException('Código de verificação inválido ou expirado.');
      }
      await this.redisService.set(
        redisKey,
        otpData,
        this.computeRemainingOtpTtl(otpData.expiresAt),
      );
      throw new BadRequestException('Código de verificação inválido ou expirado.');
    }

    await this.redisService.del(redisKey);

    const newPasswordHash = await CryptoUtils.hashPassword(dto.newPassword);
    await this.usersService.updatePassword(user.id, newPasswordHash);

    await this.revokeUserSessions(user.id);
    await this.redisService.del(`auth:account_locked:${user.id}`);
    await this.redisService.del(`auth:login_attempts:${user.id}`);
    await this.redisService.del(`auth:login_lock_level:${user.id}`);

    await this.auditService.log({
      userId: user.id,
      action: 'AUTH_PASSWORD_RESET',
      entity: 'User',
      entityId: user.id,
      details: { email: user.email, sessionsRevoked: true },
      ipAddress,
    });

    return {
      message: 'Palavra-passe redefinida com sucesso. Pode agora iniciar sessão com as novas credenciais.',
    };
  }

  private async generateTokens(
    userId: string,
    email: string,
    role: Role,
    profileId?: string,
    name?: string,
    sid?: string,
  ): Promise<AuthTokens> {
    const basePayload = {
      sub: userId,
      email,
      role,
      profileId,
      name,
      ...(sid ? { sid } : {}),
    };

    const accessPayload: JwtPayload = { ...basePayload, tokenType: 'access' };
    const refreshPayload: JwtPayload = { ...basePayload, tokenType: 'refresh' };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.jwtSecret,
        expiresIn: this.accessExpiration as any,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.jwtSecret,
        expiresIn: this.refreshExpiration as any,
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn: this.accessExpiration,
      tokenType: 'Bearer',
    };
  }
}
