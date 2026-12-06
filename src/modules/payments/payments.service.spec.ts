import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';
import { PaymentGatewayService } from './payment-gateway.service.js';
import { Role } from '../../generated/prisma/client.js';
import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';

describe('PaymentsService (GpayGo Exclusive Flow)', () => {
  let service: PaymentsService;
  let mockRepo: any;
  let mockAudit: any;

  beforeEach(() => {
    mockRepo = {
      findProfileWithUserByUserId: vi.fn(),
      findProfileByUserId: vi.fn(),
      findLatestUnpaidRequestForProvider: vi.fn(),
      findLatestUnpaidRequestForClient: vi.fn(),
      findRequestById: vi.fn(),
      findByRequestId: vi.fn(),
      findByGpayTransactionId: vi.fn(),
      findById: vi.fn(),
      findMany: vi.fn(),
      createPaymentTransaction: vi.fn(),
      confirmPaymentTransaction: vi.fn(),
      markPaymentFailed: vi.fn(),
      releasePaymentTransaction: vi.fn(),
    };
    mockAudit = { log: vi.fn().mockResolvedValue(undefined) };
    service = new PaymentsService(mockRepo, mockAudit, new PaymentGatewayService());
  });

  it('deve criar pagamento GpayGo enviando apenas amount e payment_method, gerando transaction_id AUT0N0M0S e guardando na BD', async () => {
    mockRepo.findProfileWithUserByUserId.mockResolvedValue({
      id: 'prof-prov',
      userId: 'usr-prov',
      name: 'João Canalizador',
      phone: '943558106',
      user: { email: 'joao@autonomous.ao', phone: '943558106' },
    });
    mockRepo.findLatestUnpaidRequestForProvider.mockResolvedValue({
      id: 'req-done-1',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      serviceName: 'Canalização',
      status: 'completed',
      currency: 'AOA',
      isUrgent: false,
      client: {
        id: 'prof-cli',
        userId: 'usr-cli',
        name: 'cajamba',
        phone: '943558106',
        user: { email: 'romeucajamba07@gmail.com', phone: '943558106' },
      },
      provider: { id: 'prof-prov', userId: 'usr-prov', name: 'João Canalizador' },
    });
    mockRepo.findByRequestId.mockResolvedValue(null);
    mockRepo.createPaymentTransaction.mockImplementation(async (data: any) => ({
      id: 'pay-1',
      ...data,
    }));

    const result = await service.createPayment(
      { amount: 19000, payment_method: 'reference' },
      { sub: 'usr-prov', email: 'joao@autonomous.ao', role: Role.PROVIDER, profileId: 'prof-prov' },
    );

    expect(result.payment.amount).toBe(19000);
    expect(result.payment.platformNet).toBe(1900);
    expect(result.payment.providerNet).toBe(17100);
    expect(result.paymentReference.transactionId).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(result.paymentReference.entity).toBeDefined();
    expect(result.paymentReference.referenceNumber).toBeDefined();
    expect(mockRepo.createPaymentTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 19000,
        paymentMethod: 'reference',
        stripePaymentIntentId: result.paymentReference.transactionId,
        gpayTransactionId: result.paymentReference.transactionId,
      }),
    );
  });

  it('deve rejeitar criação de pagamento se a solicitação vinculada já estiver paga', async () => {
    mockRepo.findProfileWithUserByUserId.mockResolvedValue({
      id: 'prof-cli',
      userId: 'usr-cli',
      name: 'Ana',
      user: { email: 'ana@autonomous.ao' },
    });
    mockRepo.findLatestUnpaidRequestForClient.mockResolvedValue({
      id: 'req-paid',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      status: 'completed',
      client: { id: 'prof-cli', userId: 'usr-cli', name: 'Ana' },
    });
    mockRepo.findByRequestId.mockResolvedValue({
      id: 'pay-existing',
      status: 'succeeded',
    });

    await expect(
      service.createPayment(
        { amount: 15000, payment_method: 'reference' },
        { sub: 'usr-cli', email: 'ana@autonomous.ao', role: Role.CLIENT, profileId: 'prof-cli' },
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('deve listar os dois métodos oficiais (wallet e GpayGo reference) em getAvailablePaymentMethods', async () => {
    const res = await service.getAvailablePaymentMethods({
      sub: 'usr-cli',
      email: 'c@t.ao',
      role: Role.CLIENT,
    });

    expect(res.methods).toHaveLength(2);
    expect(res.methods.map((m) => m.code)).toEqual(['wallet', 'reference']);
    expect(res.methods.find((m) => m.code === 'reference')?.provider).toBe('gpaygo');
  });

  it('deve processar webhook oficial GpayGo validando webhook-secret-key para status Sucess/Concluído e failed', async () => {
    process.env.GPAY_WEBHOOK_SECRET_KEY = 'secret_gpaygo_panel_2026';
    const mockNotifications = { notifyUser: vi.fn().mockResolvedValue(undefined) } as any;
    mockRepo.findByGpayTransactionId.mockResolvedValue({
      id: 'pay-gpay-1',
      requestId: 'req-gpay-1',
      amount: 19000,
      currency: 'AOA',
      status: 'processing',
      platformNet: 1900,
      providerNet: 17100,
      client: { userId: 'usr-cli-1' },
      provider: { userId: 'usr-prov-1' },
    });
    mockRepo.confirmPaymentTransaction.mockResolvedValue({
      id: 'pay-gpay-1',
      status: 'succeeded',
      escrowStatus: 'released',
    });
    mockRepo.markPaymentFailed.mockResolvedValue({
      id: 'pay-gpay-1',
      status: 'payment_failed',
    });

    const svcWithGateway = new PaymentsService(
      mockRepo,
      mockAudit,
      new PaymentGatewayService(),
      mockNotifications,
    );

    const gpayPayload = {
      event: 'transaction.updated',
      data: {
        amount: 19000,
        status: 'failed',
        customer: {
          name: 'cajamba-teste',
          email: 'romeucajambateste@gmail.com',
          phone: '943558106',
        },
        reference: {
          nib: null,
          entity: '11424',
          dueDate: '2026-10-09T10:08:59',
          referenceNumber: '833127208',
        },
        payment_method: 'reference',
        transaction_id: 'AUT0N0M0S6772A9F1',
      },
    };

    // Chave errada -> 401
    await expect(
      svcWithGateway.handleGpayWebhook(gpayPayload, 'chave_errada'),
    ).rejects.toThrow(UnauthorizedException);

    // Chave correta + failed -> marca payment_failed
    const failRes = await svcWithGateway.handleGpayWebhook(
      gpayPayload,
      'secret_gpaygo_panel_2026',
    );
    expect(failRes.payment.status).toBe('payment_failed');

    // Chave correta + "Sucess" -> confirma pagamento e credita carteira do prestador
    const paidRes = await svcWithGateway.handleGpayWebhook(
      {
        ...gpayPayload,
        data: { ...gpayPayload.data, status: 'Sucess' },
      },
      'secret_gpaygo_panel_2026',
    );
    expect(paidRes.payment.status).toBe('succeeded');
    expect(paidRes.creditedToProvider).toBe(17100);
    expect(mockRepo.confirmPaymentTransaction).toHaveBeenCalledWith('pay-gpay-1', 'req-gpay-1');
    expect(mockNotifications.notifyUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'usr-prov-1',
        title: expect.stringMatching(/Carteira digital creditada/i),
      }),
    );

    delete process.env.GPAY_WEBHOOK_SECRET_KEY;
  });

  it('deve permitir ao prestador gerar referência GpayGo após serviço concluído e ao cliente consultá-la', async () => {
    const mockNotifications = { notifyUser: vi.fn().mockResolvedValue(undefined) } as any;

    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-done-1',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      serviceName: 'Canalização Cozinha',
      status: 'completed',
      agreedAmount: 19000,
      currency: 'AOA',
      isUrgent: false,
      client: {
        id: 'prof-cli',
        userId: 'usr-cli',
        name: 'cajamba',
        phone: '943558106',
        user: { email: 'romeucajamba07@gmail.com', phone: '943558106' },
      },
      provider: { id: 'prof-prov', userId: 'usr-prov', name: 'João Canalizador' },
    });
    mockRepo.findByRequestId.mockResolvedValue(null);
    mockRepo.createPaymentTransaction.mockImplementation(async (data: any) => ({
      id: 'pay-ref-1',
      ...data,
    }));

    const svc = new PaymentsService(
      mockRepo,
      mockAudit,
      new PaymentGatewayService(),
      mockNotifications,
    );

    const created = await svc.generateProviderPaymentReference(
      'req-done-1',
      { amount: 19000, payment_method: 'reference' },
      { sub: 'usr-prov', email: 'prov@t.ao', role: Role.PROVIDER, profileId: 'prof-prov' },
    );

    expect(created.payment.amount).toBe(19000);
    expect(created.paymentReference.transactionId).toMatch(/^AUT0N0M0S\d{4}[A-Z0-9]{4}$/);
    expect(created.paymentReference.entity).toBeDefined();
    expect(created.paymentReference.referenceNumber).toBeDefined();

    mockRepo.findByRequestId.mockResolvedValue(created.payment);
    const fetched = await svc.getPaymentReferenceForRequest('req-done-1', {
      sub: 'usr-cli',
      email: 'cli@t.ao',
      role: Role.CLIENT,
      profileId: 'prof-cli',
    });
    expect(fetched.paymentReference.referenceNumber).toBe(created.paymentReference.referenceNumber);
  });

  it('deve rejeitar emissão de referência pelo prestador se o serviço ainda não estiver completed', async () => {
    mockRepo.findRequestById.mockResolvedValue({
      id: 'req-open-1',
      clientId: 'prof-cli',
      providerId: 'prof-prov',
      status: 'accepted',
      agreedAmount: 15000,
      client: { id: 'prof-cli', userId: 'usr-cli' },
      provider: { id: 'prof-prov', userId: 'usr-prov' },
    });

    await expect(
      service.generateProviderPaymentReference(
        'req-open-1',
        { amount: 15000, payment_method: 'reference' },
        { sub: 'usr-prov', email: 'prov@t.ao', role: Role.PROVIDER, profileId: 'prof-prov' },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
