import { Injectable, Logger, Optional } from '@nestjs/common';
import { NotificationsRepository } from './notifications.repository.js';
import { QueuesService } from '../../infra/queues/queues.service.js';
import { QueryNotificationsDto } from './dto/query-notifications.dto.js';
import { RegisterDeviceTokenDto } from './dto/register-device-token.dto.js';
import type { JwtPayload } from '../../common/types/jwt-payload.type.js';

export interface SendUserNotificationInput {
  userId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channel?: 'in_app' | 'push' | 'email' | 'sms';
  phone?: string;
  email?: string;
  sendEmail?: boolean;
  critical?: boolean;
  idempotencyKey?: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly repository: NotificationsRepository,
    @Optional() private readonly queuesService?: QueuesService,
  ) {}

  /**
   * Persiste notificação in-app e enfileira envio push/SMS assíncrono (tolerante a falhas de Redis)
   */
  async notifyUser(input: SendUserNotificationInput) {
    const notification = await this.repository.create({
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      data: input.data,
      channel: input.channel || 'push',
    });

    if (this.queuesService) {
      try {
        const deviceTokens = await this.repository.findActiveDeviceTokens(input.userId);
        await this.queuesService.enqueueNotification(
          {
            type: 'push',
            userId: input.userId,
            title: input.title,
            body: input.body,
            data: input.data,
            notificationType: input.type,
            phone: input.phone,
            deviceTokens,
          },
          input.idempotencyKey,
        );

        let targetEmail = input.email;
        let targetPhone = input.phone;
        let targetName: string | undefined;

        if ((input.sendEmail || input.critical) && (!targetEmail || !targetPhone) && this.repository.findUserContact) {
          const contact = await this.repository.findUserContact(input.userId);
          targetEmail = targetEmail || contact?.email || undefined;
          targetPhone = targetPhone || contact?.phone || undefined;
          targetName = contact?.name || undefined;
        }

        // Envio por email (quando fornecido email, sendEmail=true ou ação crítica)
        if (targetEmail && (input.email || input.sendEmail || input.critical)) {
          await this.queuesService.enqueueNotification({
            type: 'email',
            userId: input.userId,
            email: targetEmail,
            name: targetName,
            notificationType: input.type,
            data: input.data,
            subject: `[Autonomous] ${input.title}`,
            message: input.body,
            title: input.title,
            body: input.body,
          });
        }

        // Envio por SMS para ações críticas (disputas, reembolsos, bloqueio de cartão, saques)
        if (input.critical && targetPhone) {
          await this.queuesService.enqueueNotification({
            type: 'sms',
            userId: input.userId,
            phone: targetPhone,
            message: `[Autonomous] ${input.title}: ${input.body}`.slice(0, 160),
          });
        }
      } catch (err) {
        this.logger.warn(
          `[NOTIFY_QUEUE_FALLBACK] Notificação ${notification.id} gravada in-app, mas falhou enfileiramento multicanal: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return notification;
  }

  /**
   * Notifica múltiplos utilizadores em lote (ex.: prestadores elegíveis sobre novo pedido / urgente)
   */
  async notifyManyUsers(inputs: SendUserNotificationInput[]) {
    return Promise.allSettled(inputs.map((i) => this.notifyUser(i)));
  }

  /**
   * Agenda lembretes automáticos antes de um serviço agendado (24h e 1h antes)
   */
  async scheduleBookingReminders(params: {
    requestId: string;
    serviceName: string;
    scheduledStartAt: Date;
    clientUserId?: string | null;
    providerUserId?: string | null;
    clientPhone?: string | null;
    providerPhone?: string | null;
  }): Promise<{ scheduled: number }> {
    if (!this.queuesService) return { scheduled: 0 };

    const nowMs = Date.now();
    const startMs = params.scheduledStartAt.getTime();
    const offsets = [
      { label: '24h', msBefore: 24 * 60 * 60 * 1000, text: 'faltam 24 horas' },
      { label: '1h', msBefore: 60 * 60 * 1000, text: 'falta 1 hora' },
    ];

    let scheduled = 0;
    for (const offset of offsets) {
      const delayMs = startMs - offset.msBefore - nowMs;
      if (delayMs <= 0) continue;

      const recipients = [
        { userId: params.clientUserId, phone: params.clientPhone, role: 'client' },
        { userId: params.providerUserId, phone: params.providerPhone, role: 'provider' },
      ].filter((r) => Boolean(r.userId));

      for (const r of recipients) {
        try {
          await this.queuesService.enqueueNotification(
            {
              type: 'booking_reminder',
              userId: r.userId!,
              phone: r.phone || undefined,
              requestId: params.requestId,
              notificationType: 'booking_reminder',
              title: 'Lembrete de Serviço Agendado',
              body: `Lembrete: ${offset.text} para o serviço "${params.serviceName}" agendado para ${params.scheduledStartAt.toISOString()}.`,
              data: {
                requestId: params.requestId,
                reminderWindow: offset.label,
                scheduledStartAt: params.scheduledStartAt.toISOString(),
              },
            },
            `reminder:${params.requestId}:${r.role}:${offset.label}:${startMs}`,
            delayMs,
          );
          scheduled += 1;
        } catch (err) {
          this.logger.warn(
            `[REMINDER_SCHEDULE_ERROR] Falha ao agendar lembrete ${offset.label} para Request ${params.requestId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    return { scheduled };
  }

  async listMyNotifications(query: QueryNotificationsDto, user: JwtPayload) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const { items, total, unreadCount } = await this.repository.findManyByUser({
      userId: user.sub,
      unreadOnly: query.unreadOnly,
      skip,
      take: limit,
    });

    return {
      data: items,
      unreadCount,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async markAsRead(id: string, user: JwtPayload) {
    await this.repository.markAsRead(id, user.sub);
    return { message: 'Notificação marcada como lida.' };
  }

  async markAllAsRead(user: JwtPayload) {
    const res = await this.repository.markAllAsRead(user.sub);
    return {
      message: 'Todas as notificações foram marcadas como lidas.',
      updatedCount: res.count,
    };
  }

  async getUnreadCount(user: JwtPayload) {
    const unreadCount = await this.repository.countUnread(user.sub);
    return { unreadCount };
  }

  async deleteNotification(id: string, user: JwtPayload) {
    await this.repository.deleteById(id, user.sub);
    return { message: 'Notificação removida com sucesso.' };
  }

  async registerDeviceToken(dto: RegisterDeviceTokenDto, user: JwtPayload) {
    const saved = await this.repository.upsertDeviceToken(
      user.sub,
      dto.token.trim(),
      dto.platform || 'web',
    );
    return {
      message: 'Dispositivo registado para notificações push com sucesso.',
      deviceToken: saved,
    };
  }

  async unregisterDeviceToken(token: string, user: JwtPayload) {
    await this.repository.deactivateDeviceToken(user.sub, token);
    return { message: 'Token de notificação push desativado com sucesso.' };
  }
}
