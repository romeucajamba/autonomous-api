import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DisputesService } from './disputes.service.js';
import { Role } from '../../generated/prisma/client.js';

describe('DisputesService', () => {
  let service: DisputesService;
  let mockRepo: any;
  let mockAudit: any;
  let mockRefunds: any;
  let mockPayments: any;
  let mockNotify: any;

  const clientUser = {
    sub: 'usr-cli',
    email: 'cli@t.ao',
    role: Role.CLIENT,
    profileId: 'prof-cli',
  };
  const adminUser = {
    sub: 'usr-adm',
    email: 'adm@t.ao',
    role: Role.ADMIN,
  };

  beforeEach(() => {
    mockRepo = {
      findProfileByUserId: vi.fn(),
      findRequestForDispute: vi.fn(),
      findChatMessageForRequest: vi.fn(),
      createDispute: vi.fn(),
      findById: vi.fn(),
      addEvidence: vi.fn(),
      updateStatus: vi.fn(),
      markResolved: vi.fn(),
      findMany: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    mockRefunds = { createRefund: vi.fn().mockResolvedValue({ refund: { id: 'ref-1' } }) };
    mockPayments = { releasePayment: vi.fn().mockResolvedValue({ payment: { id: 'pay-1' } }) };
    mockNotify = {
      notifyUser: vi.fn().mockResolvedValue({}),
      notifyManyUsers: vi.fn().mockResolvedValue([]),
    };

    service = new DisputesService(
      mockRepo,
      mockAudit,
      mockRefunds,
      mockPayments,
      mockNotify,
    );
  });

  it('deve abrir disputa por cliente e notificar contraparte via canal crítico', async () => {
    mockRepo.findRequestForDispute.mockResolvedValue({
      id: 'req-1',
      serviceName: 'Canalização',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      client: { id: 'prof-cli', userId: 'usr-cli', user: { email: 'cli@t.ao' } },
      provider: { id: 'prof-prov', userId: 'usr-prov', phone: '+244923000111', user: { email: 'prov@t.ao' } },
      payments: [{ id: 'pay-1' }],
      disputes: [],
    });
    mockRepo.createDispute.mockResolvedValue({
      id: 'disp-1',
      requestId: 'req-1',
      status: 'open',
      priority: 'high',
      subject: 'Serviço incompleto',
    });

    const res = await service.openDispute(
      {
        requestId: 'req-1',
        category: 'poor_quality',
        subject: 'Serviço incompleto',
        description: 'A fuga voltou duas horas após o prestador sair.',
        priority: 'high',
      },
      clientUser,
    );

    expect(res.dispute.id).toBe('disp-1');
    expect(mockNotify.notifyUser).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'usr-prov', critical: true }),
    );
  });

  it('deve impedir abertura duplicada de disputa ativa no mesmo serviço', async () => {
    mockRepo.findRequestForDispute.mockResolvedValue({
      id: 'req-1',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      client: { userId: 'usr-cli' },
      provider: { userId: 'usr-prov' },
      disputes: [{ id: 'disp-existing', status: 'open' }],
    });

    await expect(
      service.openDispute(
        {
          requestId: 'req-1',
          category: 'no_show',
          subject: 'Não apareceu',
          description: 'Prestador não compareceu no horário.',
        },
        clientUser,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('deve anexar mensagem do chat do pedido como evidência na disputa', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'disp-1',
      requestId: 'req-1',
      status: 'open',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      client: { userId: 'usr-cli' },
      provider: { userId: 'usr-prov' },
    });
    mockRepo.findChatMessageForRequest.mockResolvedValue({
      id: 'msg-1',
      senderRole: 'provider',
      content: 'Não vou conseguir terminar hoje.',
    });
    mockRepo.addEvidence.mockResolvedValue({
      id: 'ev-1',
      evidenceType: 'chat_message',
      chatMessageId: 'msg-1',
    });

    const res = await service.addEvidence(
      'disp-1',
      { evidenceType: 'chat_message', chatMessageId: 'msg-1' },
      undefined,
      clientUser,
    );

    expect(res.evidence.chatMessageId).toBe('msg-1');
  });

  it('deve impedir terceiro estranho de anexar evidência', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'disp-1',
      status: 'open',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      client: { userId: 'usr-cli' },
      provider: { userId: 'usr-prov' },
    });

    await expect(
      service.addEvidence(
        'disp-1',
        { evidenceType: 'note', description: 'Intruso' },
        undefined,
        { sub: 'usr-other', email: 'o@t.ao', role: Role.CLIENT },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deve mediar e resolver disputa com reembolso parcial automático integrado', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'disp-1',
      requestId: 'req-1',
      paymentId: 'pay-1',
      status: 'in_review',
      subject: 'Serviço incompleto',
      client: { userId: 'usr-cli', user: { email: 'cli@t.ao' } },
      provider: { userId: 'usr-prov', user: { email: 'prov@t.ao' } },
    });
    mockRepo.markResolved.mockResolvedValue({
      id: 'disp-1',
      status: 'resolved',
      resolutionType: 'partial_refund',
      resolutionAmount: 10000,
    });

    const res = await service.resolveDispute(
      'disp-1',
      {
        resolutionType: 'partial_refund',
        resolutionAmount: 10000,
        resolutionNote: 'Aprovado reembolso parcial de 10.000 AOA com base nas fotos.',
      },
      adminUser,
    );

    expect(res.dispute.status).toBe('resolved');
    expect(mockRefunds.createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: 'pay-1',
        disputeId: 'disp-1',
        amount: 10000,
      }),
      adminUser,
      undefined,
    );
    expect(mockNotify.notifyManyUsers).toHaveBeenCalled();
  });

  it('deve exigir motivo ao escalar disputa', async () => {
    mockRepo.findById.mockResolvedValue({
      id: 'disp-1',
      status: 'in_review',
      client: { userId: 'usr-cli' },
      provider: { userId: 'usr-prov' },
    });

    await expect(
      service.updateDisputeStatus('disp-1', { status: 'escalated' }, adminUser),
    ).rejects.toThrow(BadRequestException);
  });
});
