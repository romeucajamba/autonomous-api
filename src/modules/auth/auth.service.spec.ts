import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { Role, UserStatus } from '../../generated/prisma/client.js';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { TotpUtils } from '../../common/utils/totp.utils.js';
import {
  ConflictException,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
  HttpException,
} from '@nestjs/common';

describe('AuthService', () => {
  let authService: AuthService;
  let mockUsersService: any;
  let mockJwtService: any;
  let mockConfigService: any;
  let mockRedisService: any;
  let mockSmsService: any;

  beforeEach(() => {
    mockUsersService = {
      findByEmail: vi.fn(),
      findByPhone: vi.fn(),
      findByPhoneOrEmail: vi.fn(),
      findByGoogleId: vi.fn(),
      linkGoogleAccount: vi.fn().mockResolvedValue(undefined),
      updateTwoFactor: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn(),
      create: vi.fn(),
      activateUser: vi.fn(),
      updatePassword: vi.fn().mockResolvedValue(undefined),
    };

    mockJwtService = {
      signAsync: vi.fn().mockResolvedValue('signed-token-xyz'),
      verifyAsync: vi.fn(),
    };

    mockConfigService = {
      get: vi.fn((key: string) => {
        if (key === 'JWT_SECRET') return 'test-jwt-secret-key-at-least-32-chars';
        if (key === 'JWT_ACCESS_EXPIRATION') return '15m';
        if (key === 'JWT_REFRESH_EXPIRATION') return '7d';
        return null;
      }),
    };

    mockRedisService = {
      set: vi.fn().mockResolvedValue(undefined),
      get: vi.fn(),
      del: vi.fn().mockResolvedValue(1),
    };

    mockSmsService = {
      sendActivationCode: vi.fn().mockResolvedValue(true),
      sendPasswordResetCode: vi.fn().mockResolvedValue(true),
      sendSms: vi.fn().mockResolvedValue(true),
    };

    const mockAuditService = {
      log: vi.fn().mockResolvedValue(undefined),
    };

    authService = new AuthService(
      mockUsersService,
      mockJwtService,
      mockConfigService,
      mockRedisService,
      mockAuditService as any,
      mockSmsService,
    );
  });

  describe('register', () => {
    it('deve registar um novo cliente com PENDING_VERIFICATION e enviar código OTP por SMS', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      mockUsersService.findByPhone.mockResolvedValue(null);
      mockUsersService.create.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        name: 'Carlos Cliente',
        phone: '923000000',
        role: Role.CLIENT,
        status: UserStatus.PENDING_VERIFICATION,
        passwordHash: 'hashed-pass',
        profile: { id: 'prof-123' },
        wallet: {
          id: 'wallet-123',
          cardType: 'virtual',
          brand: 'Multicaixa',
          balance: 0,
          currency: 'AOA',
        },
      });

      const result = await authService.register({
        email: 'cliente@teste.ao',
        password: 'Password123!',
        name: 'Carlos Cliente',
        phone: '923000000',
      });

      expect(result.message).toContain('código de ativação de 6 dígitos');
      expect(result.requiresActivation).toBe(true);
      expect(result.smsSent).toBe(true);
      expect(result.wallet?.id).toBe('wallet-123');
      expect(result.user.email).toBe('cliente@teste.ao');
      expect(result.user.status).toBe(UserStatus.PENDING_VERIFICATION);
      expect(mockSmsService.sendActivationCode).toHaveBeenCalledWith(
        '923000000',
        expect.any(String),
        'Carlos Cliente',
      );
      expect(mockRedisService.set).toHaveBeenCalledWith(
        'auth:sms_otp:usr-123',
        expect.objectContaining({
          code: expect.any(String),
          attempts: 0,
          expiresAt: expect.any(Number),
        }),
        300,
      );
    });

    it('deve lançar ConflictException se o email já estiver registado', async () => {
      mockUsersService.findByEmail.mockResolvedValue({ id: 'existing-id' });

      await expect(
        authService.register({
          email: 'repetido@teste.ao',
          password: 'Password123!',
          name: 'Teste',
          phone: '923111222',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('deve lançar ConflictException se o telemóvel já estiver registado', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      mockUsersService.findByPhone.mockResolvedValue({ id: 'existing-phone-id' });

      await expect(
        authService.register({
          email: 'novo@teste.ao',
          password: 'Password123!',
          name: 'Teste',
          phone: '923111222',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('activateAccount', () => {
    it('deve ativar a conta com sucesso quando Redis retorna objeto já desserializado (comportamento real)', async () => {
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        name: 'Carlos Cliente',
        role: Role.CLIENT,
        status: UserStatus.PENDING_VERIFICATION,
        profile: { id: 'prof-123' },
      });

      // RedisService.get já devolve o objeto desserializado
      mockRedisService.get.mockResolvedValue({ code: '654321', attempts: 0 });
      mockUsersService.activateUser.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        name: 'Carlos Cliente',
        role: Role.CLIENT,
        status: UserStatus.ACTIVE,
      });

      const result = await authService.activateAccount({
        phoneOrEmail: '923000000',
        code: '654321',
      });

      expect(result.message).toContain('Conta ativada com sucesso');
      expect(result.tokens?.accessToken).toBe('signed-token-xyz');
      expect(result.user?.status).toBe(UserStatus.ACTIVE);
      expect(mockUsersService.activateUser).toHaveBeenCalledWith('usr-123');
      expect(mockRedisService.del).toHaveBeenCalledWith('auth:sms_otp:usr-123');
    });

    it('deve lançar BadRequestException se o código estiver incorreto', async () => {
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        status: UserStatus.PENDING_VERIFICATION,
      });

      mockRedisService.get.mockResolvedValue({ code: '654321', attempts: 0 });

      await expect(
        authService.activateAccount({
          phoneOrEmail: '923000000',
          code: '000000',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('deve lançar BadRequestException se o código tiver expirado', async () => {
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        status: UserStatus.PENDING_VERIFICATION,
      });

      mockRedisService.get.mockResolvedValue(null);

      await expect(
        authService.activateAccount({
          phoneOrEmail: '923000000',
          code: '654321',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('resendActivationCode', () => {
    it('deve reenviar novo código SMS se não estiver em cooldown', async () => {
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        name: 'Carlos Cliente',
        status: UserStatus.PENDING_VERIFICATION,
      });

      mockRedisService.get.mockResolvedValue(null);

      const result = await authService.resendActivationCode({
        phoneOrEmail: '923000000',
      });

      expect(result.message).toContain('Novo código de ativação');
      expect(mockSmsService.sendActivationCode).toHaveBeenCalledWith(
        '923000000',
        expect.any(String),
        'Carlos Cliente',
      );
    });

    it('deve rejeitar reenvio se cooldown de 60s estiver ativo', async () => {
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'cliente@teste.ao',
        phone: '923000000',
        status: UserStatus.PENDING_VERIFICATION,
      });

      mockRedisService.get.mockResolvedValue('1');

      await expect(
        authService.resendActivationCode({
          phoneOrEmail: '923000000',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('login', () => {
    it('deve lançar ForbiddenException se a conta estiver PENDING_VERIFICATION (com senha válida)', async () => {
      const realHash = await CryptoUtils.hashPassword('Password123!');
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-123',
        email: 'pendente@teste.ao',
        passwordHash: realHash,
        status: UserStatus.PENDING_VERIFICATION,
      });

      await expect(
        authService.login({
          email: 'pendente@teste.ao',
          password: 'Password123!',
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deve lançar UnauthorizedException se as credenciais forem inválidas', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);

      await expect(
        authService.login({
          email: 'naoexiste@teste.ao',
          password: 'WrongPassword',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('deve permitir login usando número de telemóvel (phoneOrEmail)', async () => {
      const realHash = await CryptoUtils.hashPassword('Password123!');
      mockUsersService.findByPhoneOrEmail.mockResolvedValue({
        id: 'usr-phone-1',
        email: 'phone@teste.ao',
        phone: '923456789',
        name: 'Manuel Telefone',
        role: Role.CLIENT,
        status: UserStatus.ACTIVE,
        passwordHash: realHash,
        profile: { id: 'prof-1' },
      });
      mockRedisService.get.mockResolvedValue(null);

      const res = await authService.login({
        phoneOrEmail: '923456789',
        password: 'Password123!',
      });

      expect(res.tokens?.accessToken).toBe('signed-token-xyz');
      expect(mockUsersService.findByPhoneOrEmail).toHaveBeenCalledWith('923456789');
    });

    it('deve bloquear temporariamente a conta na 5.ª tentativa falhada de senha (HTTP 423)', async () => {
      const realHash = await CryptoUtils.hashPassword('SenhaCerta123!');
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-lock-1',
        email: 'lock@teste.ao',
        passwordHash: realHash,
        status: UserStatus.ACTIVE,
      });
      // Sem bloqueio ativo, mas já com 4 falhas anteriores
      mockRedisService.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(4);

      await expect(
        authService.login({
          email: 'lock@teste.ao',
          password: 'SenhaErrada!',
        }),
      ).rejects.toThrow(HttpException);

      expect(mockRedisService.set).toHaveBeenCalledWith(
        'auth:account_locked:usr-lock-1',
        expect.any(Number),
        900,
      );
    });

    it('deve exigir desafio 2FA (TOTP) no login quando 2FA está ativo', async () => {
      const realHash = await CryptoUtils.hashPassword('Password123!');
      const secret = TotpUtils.generateSecret();
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-2fa-1',
        email: '2fa@teste.ao',
        name: 'User 2FA',
        role: Role.CLIENT,
        status: UserStatus.ACTIVE,
        passwordHash: realHash,
        twoFactorEnabled: true,
        twoFactorMethod: 'totp',
        twoFactorSecret: secret,
        profile: { id: 'prof-2fa' },
      });
      mockRedisService.get.mockResolvedValue(null);

      const challengeRes = await authService.login({
        email: '2fa@teste.ao',
        password: 'Password123!',
      });

      expect((challengeRes as any).requiresTwoFactor).toBe(true);
      expect((challengeRes as any).challengeToken).toBeDefined();
    });
  });

  describe('refreshToken', () => {
    it('deve renovar os tokens com sucesso quando o refresh token é válido e coincide com o Redis', async () => {
      const validRefreshToken = 'valid-refresh-token';
      mockJwtService.verifyAsync.mockResolvedValue({
        sub: 'usr-123',
        email: 'user@teste.ao',
        role: Role.CLIENT,
        tokenType: 'refresh',
      });

      mockRedisService.get.mockResolvedValue(validRefreshToken);

      mockUsersService.findById.mockResolvedValue({
        id: 'usr-123',
        email: 'user@teste.ao',
        role: Role.CLIENT,
        status: UserStatus.ACTIVE,
        profile: { id: 'prof-123' },
      });

      const result = await authService.refreshToken(validRefreshToken);

      expect(result.message).toBe('Tokens renovados com sucesso.');
      expect(result.tokens.accessToken).toBe('signed-token-xyz');
      expect(result.tokens.refreshToken).toBe('signed-token-xyz');
      expect(mockRedisService.set).toHaveBeenCalled();
    });

    it('deve rejeitar se um Access Token for enviado no endpoint de refresh', async () => {
      mockJwtService.verifyAsync.mockResolvedValue({
        sub: 'usr-123',
        email: 'user@teste.ao',
        tokenType: 'access',
      });

      await expect(authService.refreshToken('access-token-here')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('deve lançar UnauthorizedException quando o token JWT é inválido ou expirou', async () => {
      mockJwtService.verifyAsync.mockRejectedValue(new Error('jwt expired'));

      await expect(authService.refreshToken('expired-token')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('deve lançar UnauthorizedException se o token no Redis for diferente', async () => {
      mockJwtService.verifyAsync.mockResolvedValue({
        sub: 'usr-123',
        email: 'user@teste.ao',
        tokenType: 'refresh',
      });
      mockRedisService.get.mockResolvedValue('outra-sessao-diferente');

      await expect(authService.refreshToken('token-antigo')).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('logout', () => {
    it('deve revogar o refresh token e registar timestamp de revogação no Redis', async () => {
      const result = await authService.logout('usr-123');
      expect(mockRedisService.del).toHaveBeenCalledWith('auth:refresh:usr-123');
      expect(mockRedisService.set).toHaveBeenCalledWith(
        'auth:revoked_at:usr-123',
        expect.any(Number),
        expect.any(Number),
      );
      expect(result.message).toBe('Sessão terminada com sucesso.');
    });
  });

  describe('forgotPassword', () => {
    it('deve gerar código OTP e enviar por SMS quando o email existe', async () => {
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-1',
        email: 'existente@teste.ao',
        phone: '923000111',
        name: 'Manuel Silva',
        status: UserStatus.ACTIVE,
      });
      mockRedisService.get.mockResolvedValue(null);

      const result = await authService.forgotPassword({
        email: 'existente@teste.ao',
      });

      expect(result.message).toContain('código de verificação de 6 dígitos');
      expect(mockRedisService.set).toHaveBeenCalledWith(
        'auth:reset_otp:usr-1',
        expect.objectContaining({
          code: expect.any(String),
          attempts: 0,
          expiresAt: expect.any(Number),
        }),
        300,
      );
      expect(mockSmsService.sendPasswordResetCode).toHaveBeenCalled();
    });

    it('deve devolver resposta genérica sem revelar inexistência de email (anti-enumeração)', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);

      const result = await authService.forgotPassword({ email: 'inexistente@teste.ao' });
      expect(result.message).toContain('Se existir uma conta');
      expect(mockSmsService.sendPasswordResetCode).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    it('deve redefinir a palavra-passe com sucesso quando o código OTP é válido', async () => {
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-1',
        email: 'recuperar@teste.ao',
        status: UserStatus.ACTIVE,
      });
      mockRedisService.get.mockResolvedValue({ code: '123456', attempts: 0 });

      const result = await authService.resetPassword({
        email: 'recuperar@teste.ao',
        code: '123456',
        newPassword: 'NovaSenhaForte123!',
      });

      expect(result.message).toContain('redefinida com sucesso');
      expect(mockUsersService.updatePassword).toHaveBeenCalled();
      expect(mockRedisService.del).toHaveBeenCalledWith('auth:reset_otp:usr-1');
      expect(mockRedisService.del).toHaveBeenCalledWith('auth:refresh:usr-1');
    });

    it('deve rejeitar redefinição quando o código OTP está incorreto', async () => {
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-1',
        email: 'recuperar@teste.ao',
        status: UserStatus.ACTIVE,
      });
      mockRedisService.get.mockResolvedValue({ code: '123456', attempts: 0 });

      await expect(
        authService.resetPassword({
          email: 'recuperar@teste.ao',
          code: '999999',
          newPassword: 'NovaSenhaForte123!',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mockUsersService.updatePassword).not.toHaveBeenCalled();
    });

    it('deve lançar ForbiddenException se a conta estiver suspensa', async () => {
      mockUsersService.findByEmail.mockResolvedValue({
        id: 'usr-1',
        email: 'suspenso@teste.ao',
        status: UserStatus.SUSPENDED,
      });

      await expect(
        authService.resetPassword({
          email: 'suspenso@teste.ao',
          code: '123456',
          newPassword: 'NovaSenhaForte123!',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
