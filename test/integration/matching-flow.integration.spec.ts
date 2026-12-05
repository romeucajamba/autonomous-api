import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { BookingsController } from '../../src/modules/bookings/bookings.controller.js';
import { BookingsService } from '../../src/modules/bookings/bookings.service.js';
import { BookingsRepository } from '../../src/modules/bookings/bookings.repository.js';
import { AntiFraudService } from '../../src/modules/security/anti-fraud.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { ChatRepository } from '../../src/modules/chat/chat.repository.js';
import { ChatGateway } from '../../src/modules/chat/chat.gateway.js';
import { NotificationsService } from '../../src/modules/notifications/notifications.service.js';
import { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { RedisService } from '../../src/infra/redis/redis.service.js';
import { Role } from '../../src/generated/prisma/client.js';
import { createIntegrationApp, type IntegrationTestContext } from './test-harness.js';

describe('Integration: Fluxo Crítico de Matching, Orçamento, Agenda e Antifraude', () => {
  let ctx: IntegrationTestContext;
  let clientToken: string;
  let otherClientToken: string;
  let providerToken: string;

  const requestsStore = new Map<string, any>();
  const slotsStore: any[] = [];
  const fraudAlertsStore: any[] = [];
  const redisStore = new Map<string, unknown>();

  const clientProfile = {
    id: 'prof-client-1',
    userId: 'usr-client-1',
    name: 'Maria Cliente',
    phone: '+244923000001',
    role: 'client',
    clientReputationScore: 5.0,
    clientReputationTier: 'EXCELENTE',
    clientCompletedCount: 2,
    clientCancellationCount: 0,
    clientCancellationRate: 0,
    user: { id: 'usr-client-1', email: 'maria@autonomous.ao', phone: '+244923000001' },
  };

  const providerProfile = {
    id: 'prof-prov-1',
    userId: 'usr-prov-1',
    name: 'João Canalizador',
    phone: '+244923000002',
    role: 'professional',
    workArea: 'Luanda - Talatona',
    rating: 4.9,
    reviewCount: 42,
    isAvailable: true,
    isAvailableNow: true,
    baseLatitude: -8.916,
    baseLongitude: 13.188,
    serviceRadiusKm: 20,
    approvalStatus: 'approved',
    maxConcurrentBookings: 1,
    availability: { blockedDates: [] },
    scheduleSlots: slotsStore,
    services: [{ id: 'svc-1', name: 'Reparação de Canalização', priceAmount: 18000 }],
    user: { id: 'usr-prov-1', email: 'joao@autonomous.ao', phone: '+244923000002', status: 'ACTIVE' },
  };

  beforeEach(async () => {
    requestsStore.clear();
    slotsStore.length = 0;
    fraudAlertsStore.length = 0;
    redisStore.clear();

    let reqSeq = 1;

    const mockBookingsRepo: Partial<BookingsRepository> & Record<string, any> = {
      findProfileByIdOrUserId: vi.fn(async (id: string) => {
        if (id === clientProfile.id || id === clientProfile.userId) return clientProfile;
        if (id === providerProfile.id || id === providerProfile.userId) return providerProfile;
        return null;
      }),
      findCandidatesForAutoMatch: vi.fn(async () => [
        { ...providerProfile, scheduleSlots: [...slotsStore] },
      ]),
      findProviderById: vi.fn(async (id: string) =>
        id === providerProfile.id ? providerProfile : null,
      ),
      findOverlappingActiveSlots: vi.fn(
        async (providerId: string, startAt: Date, endAt: Date, excludeRequestId?: string) =>
          slotsStore.filter(
            (s) =>
              s.providerId === providerId &&
              s.requestId !== excludeRequestId &&
              new Date(s.startAt) < endAt &&
              new Date(s.endAt) > startAt,
          ),
      ),
      upsertBookingSlot: vi.fn(async (data: any) => {
        const slot = { id: `slot-${slotsStore.length + 1}`, slotType: 'booking', ...data };
        slotsStore.push(slot);
        return slot;
      }),
      releaseBookingSlot: vi.fn(async (requestId: string) => {
        const idx = slotsStore.findIndex((s) => s.requestId === requestId);
        if (idx >= 0) slotsStore.splice(idx, 1);
      }),
      create: vi.fn(async (data: any) => {
        const id = `req-${reqSeq++}`;
        const created = {
          id,
          ...data,
          status: data.status || 'pending',
          client: clientProfile,
          provider: providerProfile,
          createdAt: new Date(),
        };
        requestsStore.set(id, created);
        return created;
      }),
      findById: vi.fn(async (id: string) => requestsStore.get(id) ?? null),
      update: vi.fn(async (id: string, data: any) => {
        const current = requestsStore.get(id);
        const updated = { ...current, ...data };
        requestsStore.set(id, updated);
        return updated;
      }),
      recalculateClientReputation: vi.fn(async () => ({
        clientReputationScore: 4.9,
        clientReputationTier: 'EXCELENTE',
        clientCompletedCount: 3,
        clientCancellationCount: 0,
        clientCancellationRate: 0,
      })),
    };

    const mockPrisma = {
      request: {
        count: vi.fn(async ({ where }: any) => {
          const all = [...requestsStore.values()];
          return all.filter((r) => {
            if (where.clientId && r.clientId !== where.clientId) return false;
            if (where.status && r.status !== where.status) return false;
            if (where.createdAt?.gte && new Date(r.createdAt) < where.createdAt.gte) return false;
            return true;
          }).length;
        }),
      },
      fraudAlert: {
        create: vi.fn(async ({ data }: any) => {
          const alert = { id: `fa-${fraudAlertsStore.length + 1}`, ...data };
          fraudAlertsStore.push(alert);
          return alert;
        }),
      },
    };

    const mockRedis = {
      get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
      set: vi.fn(async (key: string, value: unknown) => {
        redisStore.set(key, value);
      }),
      del: vi.fn(async (key: string) => {
        redisStore.delete(key);
      }),
    };

    const mockChatRepository = {
      createRoom: vi.fn().mockResolvedValue({ id: 'room-1' }),
      findRoomByRequestId: vi.fn().mockResolvedValue({ id: 'room-1' }),
      createMessage: vi.fn().mockResolvedValue({ id: 'msg-1' }),
      softDeleteMessagesByRequestId: vi.fn().mockResolvedValue({ count: 0 }),
      softDeleteRoomByRequestId: vi.fn().mockResolvedValue(undefined),
      softDeleteRoom: vi.fn().mockResolvedValue(undefined),
    };

    const mockChatGateway = {
      emitToRoom: vi.fn(),
      emitRoomClosed: vi.fn(),
      server: { to: vi.fn().mockReturnValue({ emit: vi.fn() }) },
    };

    const mockNotifications = {
      notifyUser: vi.fn().mockResolvedValue(undefined),
      notifyManyUsers: vi.fn().mockResolvedValue(undefined),
      scheduleReminder: vi.fn().mockResolvedValue(undefined),
      scheduleBookingReminders: vi.fn().mockResolvedValue(undefined),
      cancelRemindersForRequest: vi.fn().mockResolvedValue(undefined),
      cancelBookingReminders: vi.fn().mockResolvedValue(undefined),
    };

    const mockAudit = { log: vi.fn().mockResolvedValue(undefined) };

    ctx = await createIntegrationApp({
      controllers: [BookingsController],
      providers: [
        BookingsService,
        AntiFraudService,
        { provide: BookingsRepository, useValue: mockBookingsRepo },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: RedisService, useValue: mockRedis },
        { provide: ChatRepository, useValue: mockChatRepository },
        { provide: ChatGateway, useValue: mockChatGateway },
        { provide: NotificationsService, useValue: mockNotifications },
        { provide: AuditService, useValue: mockAudit },
      ],
    });

    clientToken = ctx.signToken({
      sub: 'usr-client-1',
      profileId: 'prof-client-1',
      role: Role.CLIENT,
    });
    otherClientToken = ctx.signToken({
      sub: 'usr-client-99',
      profileId: 'prof-client-99',
      role: Role.CLIENT,
    });
    providerToken = ctx.signToken({
      sub: 'usr-prov-1',
      profileId: 'prof-prov-1',
      role: Role.PROVIDER,
    });
  });

  afterEach(async () => {
    await ctx.app.close();
  });

  it('deve executar o ciclo completo: auto-match -> orçamento -> confirmação -> bloqueio de agenda -> conclusão', async () => {
    // 1. Cliente solicita auto-matching com data/hora agendada
    const matchRes = await request(ctx.app.getHttpServer())
      .post('/requests/auto-match')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        serviceQuery: 'canalização',
        description: 'Fuga de água urgente na tubagem da cozinha',
        serviceDate: '2026-12-20',
        serviceTime: '10:00',
        durationMinutes: 60,
        location: 'Talatona, Luanda',
      })
      .expect(201);

    const requestId = matchRes.body.request?.id || matchRes.body.id;
    expect(requestId).toBeDefined();
    expect(slotsStore).toHaveLength(1);

    // 2. Tentativa de reserva direta no mesmo horário bloqueado deve devolver 409 Conflict
    await request(ctx.app.getHttpServer())
      .post('/requests')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        providerId: 'prof-prov-1',
        serviceName: 'Canalização extra',
        description: 'Outro pedido no mesmo slot reservado',
        serviceDate: '2026-12-20',
        serviceTime: '10:30',
        durationMinutes: 60,
        priceAmount: 10000,
      })
      .expect(409);

    // 3. Prestador envia orçamento detalhado
    const quoteRes = await request(ctx.app.getHttpServer())
      .post(`/requests/${requestId}/quote`)
      .set('Authorization', `Bearer ${providerToken}`)
      .send({
        amount: 22000,
        description: 'Substituição de tubo PVC e vedantes inclusos.',
      })
      .expect(200);

    expect(quoteRes.body.request?.quoteAmount ?? quoteRes.body.quoteAmount).toBe(22000);

    // 4. Cliente confirma orçamento -> serviço aceite com valor acordado atualizado
    const confirmRes = await request(ctx.app.getHttpServer())
      .patch(`/requests/${requestId}/confirm-quote`)
      .set('Authorization', `Bearer ${clientToken}`)
      .expect(200);

    const confirmedReq = confirmRes.body.request || confirmRes.body;
    expect(confirmedReq.status).toBe('accepted');
    expect(confirmedReq.agreedAmount).toBe(22000);

    // 5. Outro cliente não autorizado não pode cancelar o pedido (403)
    await request(ctx.app.getHttpServer())
      .patch(`/requests/${requestId}/cancel`)
      .set('Authorization', `Bearer ${otherClientToken}`)
      .send({ reason: 'Tentativa indevida' })
      .expect(403);

    // 6. Prestador marca serviço como concluído
    const completeRes = await request(ctx.app.getHttpServer())
      .patch(`/requests/${requestId}/complete`)
      .set('Authorization', `Bearer ${providerToken}`)
      .expect(200);

    expect((completeRes.body.request || completeRes.body).status).toBe('completed');
  });

  it('deve bloquear novos pedidos via HTTP 429 quando cliente está em cooldown antifraude por cancelamentos abusivos', async () => {
    redisStore.set('antifraud:cancel_cooldown:usr-client-1', '1');

    const res = await request(ctx.app.getHttpServer())
      .post('/requests/auto-match')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        serviceQuery: 'canalização',
        description: 'Pedido criado durante o periodo de cooldown',
        location: 'Talatona, Luanda',
      })
      .expect(429);

    expect(res.body.statusCode).toBe(429);
    expect(res.body.message).toMatch(/demasiadas tentativas|suspensa/i);
  });

  it('deve selecionar automaticamente o prestador disponível mais próximo por GPS (Haversine) e devolver distanceKm', async () => {
    const repo = ctx.app.get(BookingsRepository) as any;
    const farProvider = {
      ...providerProfile,
      id: 'prof-far',
      userId: 'usr-far',
      name: 'Prestador Distante (Viana)',
      baseLatitude: -8.903,
      baseLongitude: 13.374, // ~20 km de Talatona
      isAvailableNow: true,
      reviewsReceived: [{ rating: 5 }, { rating: 5 }],
    };
    const nearProvider = {
      ...providerProfile,
      id: 'prof-near',
      userId: 'usr-near',
      name: 'Prestador Próximo (Talatona)',
      baseLatitude: -8.917,
      baseLongitude: 13.189, // ~0.2 km do cliente
      isAvailableNow: true,
      reviewsReceived: [{ rating: 4.8 }],
    };
    const unavailableCloser = {
      ...providerProfile,
      id: 'prof-offline',
      userId: 'usr-offline',
      name: 'Prestador Indisponível',
      baseLatitude: -8.916,
      baseLongitude: 13.188,
      isAvailableNow: false,
      reviewsReceived: [{ rating: 5 }],
    };

    repo.findCandidatesForAutoMatch.mockResolvedValueOnce([
      farProvider,
      unavailableCloser,
      nearProvider,
    ]);

    const res = await request(ctx.app.getHttpServer())
      .post('/requests/auto-match')
      .set('Authorization', `Bearer ${clientToken}`)
      .send({
        serviceQuery: 'canalização',
        description: 'Preciso de canalizador disponível mais próximo agora',
        location: 'Talatona, Luanda',
        latitude: -8.916,
        longitude: 13.188,
        maxDistanceKm: 15,
      })
      .expect(201);

    expect(res.body.matchedProvider.id).toBe('prof-near');
    expect(res.body.matchedProvider.distanceKm).toBeLessThan(1);
    expect(res.body.matchedProvider.isAvailableNow).toBe(true);
  });
});
