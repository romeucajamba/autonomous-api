import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NotificationsService } from './notifications.service.js';
import { Role } from '../../generated/prisma/client.js';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let mockRepo: any;
  let mockQueues: any;

  beforeEach(() => {
    mockRepo = {
      create: vi.fn().mockResolvedValue({
        id: 'notif-1',
        userId: 'usr-1',
        type: 'new_request',
        title: 'Novo pedido',
        body: 'Tens um novo pedido',
        isRead: false,
      }),
      findActiveDeviceTokens: vi.fn().mockResolvedValue(['fcm-token-1']),
      findManyByUser: vi.fn().mockResolvedValue({
        items: [],
        total: 0,
        unreadCount: 0,
      }),
      markAsRead: vi.fn().mockResolvedValue({ count: 1 }),
      markAllAsRead: vi.fn().mockResolvedValue({ count: 3 }),
      upsertDeviceToken: vi.fn().mockResolvedValue({
        id: 'dt-1',
        token: 'fcm-token-1',
        platform: 'android',
      }),
      deactivateDeviceToken: vi.fn().mockResolvedValue({ count: 1 }),
    };

    mockQueues = {
      enqueueNotification: vi.fn().mockResolvedValue({ id: 'job-1' }),
    };

    service = new NotificationsService(mockRepo, mockQueues);
  });

  it('deve persistir notificação in-app e enfileirar push com tokens ativos', async () => {
    const res = await service.notifyUser({
      userId: 'usr-1',
      type: 'chat_message',
      title: 'Nova mensagem',
      body: 'Olá, já cheguei!',
    });

    expect(res.id).toBe('notif-1');
    expect(mockRepo.create).toHaveBeenCalled();
    expect(mockQueues.enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'push',
        userId: 'usr-1',
        deviceTokens: ['fcm-token-1'],
      }),
      undefined,
    );
  });

  it('deve agendar lembretes automáticos (24h e 1h antes) para cliente e prestador', async () => {
    const futureDate = new Date(Date.now() + 48 * 60 * 60 * 1000);

    const res = await service.scheduleBookingReminders({
      requestId: 'req-1',
      serviceName: 'Canalização',
      scheduledStartAt: futureDate,
      clientUserId: 'usr-cli',
      providerUserId: 'usr-prov',
    });

    expect(res.scheduled).toBe(4); // 24h & 1h para ambos
    expect(mockQueues.enqueueNotification).toHaveBeenCalledTimes(4);
  });

  it('deve registar token de dispositivo para push', async () => {
    const res = await service.registerDeviceToken(
      { token: 'fcm-token-1', platform: 'android' },
      { sub: 'usr-1', email: 'a@t.ao', role: Role.CLIENT },
    );

    expect(res.deviceToken.token).toBe('fcm-token-1');
  });

  it('deve despachar push, email e SMS automaticamente em ações críticas', async () => {
    await service.notifyUser({
      userId: 'usr-1',
      type: 'dispute_resolved',
      title: 'Disputa resolvida',
      body: 'Reembolso aprovado e creditado na sua conta.',
      email: 'cli@t.ao',
      phone: '+244923111222',
      critical: true,
    });

    expect(mockQueues.enqueueNotification).toHaveBeenCalledTimes(3);
    expect(mockQueues.enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'email', email: 'cli@t.ao' }),
    );
    expect(mockQueues.enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sms', phone: '+244923111222' }),
    );
  });
});
