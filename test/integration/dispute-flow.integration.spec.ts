import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { DisputesController } from '../../src/modules/disputes/disputes.controller.js';
import { DisputesService } from '../../src/modules/disputes/disputes.service.js';
import { DisputesRepository } from '../../src/modules/disputes/disputes.repository.js';
import { RefundsService } from '../../src/modules/refunds/refunds.service.js';
import { RefundsRepository } from '../../src/modules/refunds/refunds.repository.js';
import { DataRetentionService } from '../../src/modules/security/data-retention.service.js';
import { FinancialAuditService } from '../../src/modules/security/financial-audit.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { Role } from '../../src/generated/prisma/client.js';
import {
  createIntegrationApp,
  createInMemoryFinancialAuditPrisma,
  type IntegrationTestContext,
} from './test-harness.js';

describe('Integration: Fluxo Crítico de Disputa, Evidências, Mediação RBAC, Reembolso e Legal Hold', () => {
  let ctx: IntegrationTestContext;
  let dataRetentionService: DataRetentionService;
  let clientToken: string;
  let providerToken: string;
  let supportToken: string;
  let adminToken: string;

  const clientWallet = { id: 'card-cli-1', userId: 'usr-cli-1', balance: 10000 };
  const disputesMap = new Map<string, any>();

  const serviceRequest = {
    id: 'req-disp-1',
    clientId: 'prof-cli-1',
    providerId: 'prof-prov-1',
    serviceName: 'Reparação de Fuga de Água',
    status: 'completed',
    client: {
      id: 'prof-cli-1',
      userId: 'usr-cli-1',
      name: 'Carlos Cliente',
      phone: '+244923111111',
      user: { id: 'usr-cli-1', email: 'carlos@autonomous.ao', phone: '+244923111111' },
    },
    provider: {
      id: 'prof-prov-1',
      userId: 'usr-prov-1',
      name: 'Manuel Canalizador',
      phone: '+244923222222',
      user: { id: 'usr-prov-1', email: 'manuel@autonomous.ao', phone: '+244923222222' },
    },
    payments: [
      {
        id: 'pay-disp-1',
        requestId: 'req-disp-1',
        amount: 20000,
        platformNet: 2000,
        serviceFee: 2000,
        providerNet: 18000,
        refundedAmount: 0,
        status: 'succeeded',
        escrowStatus: 'held',
        currency: 'AOA',
      },
    ],
  };

  beforeEach(async () => {
    clientWallet.balance = 10000;
    disputesMap.clear();
    serviceRequest.payments[0].refundedAmount = 0;
    serviceRequest.payments[0].platformNet = 2000;
    serviceRequest.payments[0].status = 'succeeded';
    serviceRequest.payments[0].escrowStatus = 'held';

    let dispSeq = 1;

    const mockDisputesRepo: Partial<DisputesRepository> & Record<string, any> = {
      findRequestForDispute: vi.fn(async (requestId: string) => {
        if (requestId !== serviceRequest.id) return null;
        return {
          ...serviceRequest,
          disputes: [...disputesMap.values()].filter(
            (d) => d.requestId === requestId && d.status !== 'resolved',
          ),
        };
      }),
      createDispute: vi.fn(async (data: any) => {
        const id = `disp-${dispSeq++}`;
        const dispute = {
          id,
          ...data,
          status: 'open',
          evidences: data.initialEvidences || [],
          client: serviceRequest.client,
          provider: serviceRequest.provider,
          request: serviceRequest,
          payment: serviceRequest.payments[0],
          createdAt: new Date(),
        };
        disputesMap.set(id, dispute);
        return dispute;
      }),
      findById: vi.fn(async (id: string) => disputesMap.get(id) ?? null),
      addEvidence: vi.fn(async (data: any) => {
        const disp = disputesMap.get(data.disputeId);
        const ev = { id: `ev-${disp.evidences.length + 1}`, ...data, createdAt: new Date() };
        disp.evidences.push(ev);
        return ev;
      }),
      updateStatus: vi.fn(async (id: string, data: any) => {
        const disp = disputesMap.get(id);
        Object.assign(disp, data);
        return disp;
      }),
      markResolved: vi.fn(async (id: string, data: any) => {
        const disp = disputesMap.get(id);
        Object.assign(disp, {
          ...data,
          status: 'resolved',
          resolvedAt: new Date(),
        });
        return disp;
      }),
    };

    const mockRefundsRepo: Partial<RefundsRepository> & Record<string, any> = {
      findPaymentForRefund: vi.fn(async (paymentId: string) => {
        const p = serviceRequest.payments[0];
        if (p.id !== paymentId) return null;
        return {
          ...p,
          refunds: [],
          request: {
            ...serviceRequest,
            disputes: [...disputesMap.values()].filter((d) => d.status !== 'resolved'),
          },
        };
      }),
      findClientWalletCard: vi.fn(async () => clientWallet),
      processRefundAtomic: vi.fn(async (data: any) => {
        const p = serviceRequest.payments[0];
        clientWallet.balance += data.amount;
        p.refundedAmount += data.amount;
        p.platformNet = Math.max(0, p.platformNet - data.platformFeeReversed);
        return {
          refundRecord: { id: 'ref-disp-1', ...data, status: 'processed' },
          updatedPayment: p,
          creditedCardId: clientWallet.id,
        };
      }),
    };

    const { prisma: auditPrisma } = createInMemoryFinancialAuditPrisma();
    const compositePrisma = {
      ...auditPrisma,
      user: {
        findUnique: vi.fn(async () => ({
          id: 'usr-cli-1',
          email: 'carlos@autonomous.ao',
          profile: { id: 'prof-cli-1' },
        })),
      },
      payment: { count: vi.fn().mockResolvedValue(0) },
      dispute: {
        count: vi.fn(async () =>
          [...disputesMap.values()].filter((d) => d.status !== 'resolved').length,
        ),
      },
    };

    const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    const mockNotifications = {
      notifyUser: vi.fn().mockResolvedValue(undefined),
      notifyManyUsers: vi.fn().mockResolvedValue(undefined),
    };

    ctx = await createIntegrationApp({
      controllers: [DisputesController],
      providers: [
        DisputesService,
        RefundsService,
        DataRetentionService,
        FinancialAuditService,
        { provide: DisputesRepository, useValue: mockDisputesRepo },
        { provide: RefundsRepository, useValue: mockRefundsRepo },
        { provide: PrismaService, useValue: compositePrisma },
        { provide: AuditService, useValue: mockAudit },
        { provide: NotificationsService, useValue: mockNotifications },
      ],
    });

    dataRetentionService = ctx.app.get(DataRetentionService);

    clientToken = ctx.signToken({
      sub: 'usr-cli-1',
      profileId: 'prof-cli-1',
      role: Role.CLIENT,
    });
    providerToken = ctx.signToken({
      sub: 'usr-prov-1',
      profileId: 'prof-prov-1',
      role: Role.PROVIDER,
    });
    supportToken = ctx.signToken({
      sub: 'usr-sup-1',
      role: Role.SUPPORT,
    });
    adminToken = ctx.signToken({
      sub: 'usr-adm-1',
      role: Role.ADMIN,
    });
  });

  afterEach(async () => {
    await ctx.app.close();
  });

  it('deve percorrer o ciclo completo de disputa: abertura -> evidências -> bloqueio legal de eliminação -> análise suporte -> mediação admin com reembolso parcial', async () => {
    // 1. Cliente abre disputa com evidência fotográfica inicial
    const openRes = await request(ctx.app.getHttpServer())
      .post('/disputes')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        requestId: 'req-disp-1',
        category: 'poor_quality',
        subject: 'Fuga de água voltou após intervenção',
        description: 'A junta substituída continuou a verter duas horas após a conclusão.',
        priority: 'high',
        evidenceUrls: ['https://cdn.autonomous.ao/evidences/fuga-1.jpg'],
      })
      .expect(201);

    const disputeId = openRes.body.dispute.id;
    expect(openRes.body.dispute.status).toBe('open');
    expect(openRes.body.dispute.evidences).toHaveLength(1);

    // 2. Prestador anexa nota de contra-evidência
    await request(ctx.app.getHttpServer())
      .post(`/disputes/${disputeId}/evidence`)
      .set('Authorization', `Bearer ${providerToken}`)
      .send({
        evidenceType: 'note',
        description: 'O cliente foi avisado de que a tubagem principal precisava de troca.',
      })
      .expect(201);

    // 3. Conformidade legal: eliminação de dados deve ser bloqueada enquanto há disputa aberta
    await expect(
      dataRetentionService.requestDataDeletion('usr-cli-1', 'Quero apagar a minha conta'),
    ).rejects.toThrow(/disputa/i);

    // 4. RBAC: cliente não pode resolver a própria disputa (403 Forbidden)
    await request(ctx.app.getHttpServer())
      .post(`/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        resolutionType: 'full_refund',
        resolutionNote: 'Tentativa sem permissão',
      })
      .expect(403);

    // 5. Equipa de Suporte assume a disputa para análise (in_review)
    const statusRes = await request(ctx.app.getHttpServer())
      .patch(`/disputes/${disputeId}/status`)
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ status: 'in_review' })
      .expect(200);

    expect(statusRes.body.dispute.status).toBe('in_review');

    // 6. Administrador medeia e decide reembolso parcial de 10.000 AOA (50%)
    const resolveRes = await request(ctx.app.getHttpServer())
      .post(`/disputes/${disputeId}/resolve`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        resolutionType: 'partial_refund',
        resolutionAmount: 10000,
        resolutionNote: 'Comprovado trabalho parcial; aprova-se reembolso de 50% ao cliente.',
      })
      .expect(200);

    expect(resolveRes.body.dispute.status).toBe('resolved');
    expect(clientWallet.balance).toBe(20000); // 10.000 iniciais + 10.000 reembolsados
    expect(serviceRequest.payments[0].platformNet).toBe(1000); // comissão revertida em 50%

    // 7. Após resolução, novas evidências devem ser rejeitadas (400 Bad Request)
    await request(ctx.app.getHttpServer())
      .post(`/disputes/${disputeId}/evidence`)
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        evidenceType: 'note',
        description: 'Nota tardia após resolução',
      })
      .expect(400);
  });
});
