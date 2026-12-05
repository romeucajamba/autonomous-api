import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { CryptoUtils } from '../../common/utils/crypto.utils.js';
import { AntiFraudService } from './anti-fraud.service.js';
import { FinancialAuditService } from './financial-audit.service.js';
import { DataRetentionService } from './data-retention.service.js';
import { Role } from '../../generated/prisma/client.js';

describe('Segurança & Antifraude (Secção 20)', () => {
  describe('CryptoUtils (AES-256-GCM, HMAC blind index e mascaramento)', () => {
    it('deve cifrar e decifrar IBAN e BI com AES-256-GCM usando IV aleatório', () => {
      const iban = 'AO06004000001234567890123';
      const enc1 = CryptoUtils.encryptSensitive(iban);
      const enc2 = CryptoUtils.encryptSensitive(iban);

      expect(enc1.startsWith('enc:v1:')).toBe(true);
      expect(enc1).not.toBe(enc2); // IV distinto em cada cifra
      expect(CryptoUtils.decryptSensitive(enc1)).toBe(iban);
      expect(CryptoUtils.decryptSensitive(enc2)).toBe(iban);
      expect(CryptoUtils.maskSensitive(enc1, 4, 4)).toBe('AO06*****************0123');
    });

    it('deve gerar hash cego determinístico para deduplicação independente de espaços/maiúsculas', () => {
      const h1 = CryptoUtils.hashForLookup('001234567LA042');
      const h2 = CryptoUtils.hashForLookup(' 001234567-la-042 ');
      expect(h1).toBe(h2);
      expect(h1).toHaveLength(64);
    });
  });

  describe('AntiFraudService', () => {
    let service: AntiFraudService;
    let mockPrisma: any;
    let mockAudit: any;
    let mockRedis: any;

    beforeEach(() => {
      mockPrisma = {
        user: {
          findUnique: vi.fn(),
          findMany: vi.fn(),
        },
        deviceSessionSignal: {
          create: vi.fn().mockResolvedValue({ id: 'sig-1' }),
          findMany: vi.fn().mockResolvedValue([]),
        },
        fraudAlert: {
          create: vi.fn().mockResolvedValue({ id: 'alert-1' }),
          findMany: vi.fn().mockResolvedValue([]),
          count: vi.fn().mockResolvedValue(0),
          findUnique: vi.fn(),
          update: vi.fn(),
        },
        request: {
          count: vi.fn().mockResolvedValue(0),
        },
      };
      mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
      mockRedis = {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue(undefined),
      };
      service = new AntiFraudService(mockPrisma, mockAudit, mockRedis);
    });

    it('deve aceitar BI angolano ou NIF para particulares e exigir NIF empresarial de 10 dígitos para empresas', () => {
      const biRes = service.validateAndPrepareIdentity({
        email: 'joao@exemplo.ao',
        phone: '923456789',
        accountType: 'individual',
        biNumber: '001234567LA042',
        requireDocument: true,
      });
      expect(biRes.identityDocType).toBe('BI');
      expect(biRes.identityDocEncrypted?.startsWith('enc:v1:')).toBe(true);
      expect(biRes.identityDocMasked).toBe('0012*******042');

      expect(() =>
        service.validateAndPrepareIdentity({
          email: 'empresa@exemplo.ao',
          accountType: 'company',
          biNumber: '001234567LA042',
          requireDocument: true,
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.validateAndPrepareIdentity({
          email: 'sem-doc@exemplo.ao',
          accountType: 'individual',
          requireDocument: true,
        }),
      ).toThrow(BadRequestException);
    });

    it('deve bloquear registo duplicado quando o hash do BI/NIF já existe e gerar alerta antifraude', async () => {
      const validated = service.validateAndPrepareIdentity({
        email: 'novo@exemplo.ao',
        biNumber: '001234567LA042',
      });
      mockPrisma.user.findUnique.mockResolvedValue({
        id: 'usr-existente',
        email: 'original@exemplo.ao',
      });

      await expect(
        service.assertNoDuplicateIdentity({
          validated,
          rawEmail: 'novo@exemplo.ao',
          ipAddress: '10.0.0.5',
        }),
      ).rejects.toThrow(ConflictException);
      expect(mockPrisma.fraudAlert.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ alertType: 'duplicate_identity' }),
        }),
      );
    });

    it('deve detetar múltiplas contas a partir do mesmo dispositivo e gerar alerta antifraude', async () => {
      mockPrisma.deviceSessionSignal.findMany
        .mockResolvedValueOnce([{ userId: 'u-1' }, { userId: 'u-2' }]) // same device
        .mockResolvedValueOnce([{ userId: 'u-1' }]); // same ip

      const res = await service.recordAndAnalyzeDeviceSignal({
        userId: 'u-2',
        ipAddress: '41.223.10.20',
        deviceFingerprint: 'device-abc-123',
        eventType: 'register',
      });

      expect(res.suspicious).toBe(true);
      expect(res.alertsCreated).toBe(1);
      expect(mockPrisma.fraudAlert.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ alertType: 'multi_account_device' }),
        }),
      );
    });

    it('deve bloquear criação abusiva de pedidos acima do limite horário e aplicar cooldown em cancelamentos abusivos', async () => {
      mockPrisma.request.count
        .mockResolvedValueOnce(5) // last hour >= 5
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(2);

      await expect(
        service.assertCanCreateBooking('prof-cli', 'usr-cli', '10.0.0.1'),
      ).rejects.toThrow(HttpException);

      mockPrisma.request.count.mockReset();
      mockPrisma.request.count
        .mockResolvedValueOnce(3) // cancelled 24h >= 3
        .mockResolvedValueOnce(4);

      const cancelRes = await service.evaluateCancellationAbuse(
        'prof-cli',
        'usr-cli',
        '10.0.0.1',
      );
      expect(cancelRes.abuseDetected).toBe(true);
      expect(mockRedis.set).toHaveBeenCalledWith(
        'antifraud:cancel_cooldown:usr-cli',
        expect.any(String),
        86400,
      );
    });
  });

  describe('FinancialAuditService (cadeia de integridade SHA-256)', () => {
    it('deve validar cadeia intacta e detetar adulteração de montante', async () => {
      const mockPrisma: any = {
        financialAuditLog: { findMany: vi.fn() },
      };
      const svc = new FinancialAuditService(mockPrisma);

      const genesis = '0'.repeat(64);
      const hash1 = svc.computeEntryHash({
        previousHash: genesis,
        transactionType: 'payment_created',
        entity: 'Payment',
        entityId: 'pay-1',
        actorUserId: 'usr-1',
        amount: 20000,
        currency: 'AOA',
        platformFee: 2000,
        status: 'succeeded',
      });
      const hash2 = svc.computeEntryHash({
        previousHash: hash1,
        transactionType: 'withdrawal_paid',
        entity: 'Withdrawal',
        entityId: 'w-1',
        actorUserId: 'usr-2',
        amount: 18000,
        currency: 'AOA',
        platformFee: 0,
        status: 'paid',
      });

      mockPrisma.financialAuditLog.findMany.mockResolvedValueOnce([
        {
          id: 'log-1',
          previousHash: genesis,
          entryHash: hash1,
          transactionType: 'payment_created',
          entity: 'Payment',
          entityId: 'pay-1',
          actorUserId: 'usr-1',
          amount: 20000,
          currency: 'AOA',
          platformFee: 2000,
          status: 'succeeded',
        },
        {
          id: 'log-2',
          previousHash: hash1,
          entryHash: hash2,
          transactionType: 'withdrawal_paid',
          entity: 'Withdrawal',
          entityId: 'w-1',
          actorUserId: 'usr-2',
          amount: 18000,
          currency: 'AOA',
          platformFee: 0,
          status: 'paid',
        },
      ]);

      const ok = await svc.verifyChainIntegrity();
      expect(ok.valid).toBe(true);
      expect(ok.checkedEntries).toBe(2);

      // Simular adulteração no montante do registo 2
      mockPrisma.financialAuditLog.findMany.mockResolvedValueOnce([
        {
          id: 'log-1',
          previousHash: genesis,
          entryHash: hash1,
          transactionType: 'payment_created',
          entity: 'Payment',
          entityId: 'pay-1',
          actorUserId: 'usr-1',
          amount: 20000,
          currency: 'AOA',
          platformFee: 2000,
          status: 'succeeded',
        },
        {
          id: 'log-2',
          previousHash: hash1,
          entryHash: hash2,
          transactionType: 'withdrawal_paid',
          entity: 'Withdrawal',
          entityId: 'w-1',
          actorUserId: 'usr-2',
          amount: 999999, // adulterado!
          currency: 'AOA',
          platformFee: 0,
          status: 'paid',
        },
      ]);

      const tampered = await svc.verifyChainIntegrity();
      expect(tampered.valid).toBe(false);
      expect(tampered.brokenCount).toBe(1);
    });
  });

  describe('DataRetentionService (conformidade legal e retenção)', () => {
    it('deve impedir pedido de eliminação enquanto existir pagamento retido em escrow', async () => {
      const mockPrisma: any = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'usr-1',
            profile: { id: 'prof-1' },
          }),
        },
        payment: { count: vi.fn().mockResolvedValue(1) },
        dispute: { count: vi.fn().mockResolvedValue(0) },
      };
      const svc = new DataRetentionService(mockPrisma, {
        log: vi.fn(),
      } as any);

      await expect(svc.requestDataDeletion('usr-1', 'Quero apagar')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('deve simular purga em modo dryRun respeitando janelas legais de retenção', async () => {
      const mockPrisma: any = {
        chatRoom: { count: vi.fn().mockResolvedValue(4) },
        notification: { count: vi.fn().mockResolvedValue(12) },
        deviceSessionSignal: { count: vi.fn().mockResolvedValue(8) },
      };
      const svc = new DataRetentionService(mockPrisma, {
        log: vi.fn(),
      } as any);

      const res = await svc.runRetentionPurge(
        { sub: 'adm-1', email: 'a@t.ao', role: Role.SUPER_ADMIN },
        true,
      );
      expect(res.dryRun).toBe(true);
      expect((res as any).eligibleForPurge.expiredSoftDeletedChatRooms).toBe(4);
    });
  });
});
